package frontdoor

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const workspaceStoreVersion = 1
const workspaceMetadataVersion = 1
const workspaceStoreMaxBytes = 256 << 10
const workspaceMetadataMaxBytes = 256 << 10
const workspaceStoreMaxRecords = 64
const workspacePaneCap = 6
const workspaceSplitMaxDepth = 3
const workspaceSplitMaxChildren = 4
const workspaceNameMaxRunes = 128
const workspaceDescriptionMaxRunes = 512
const workspaceRoleMaxRunes = 64
const workspaceMaxTags = 16

var workspaceTagRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

var errWorkspaceConflict = errors.New("workspace revision conflict")
var errWorkspaceNotFound = errors.New("workspace not found")
var errWorkspaceValidation = errors.New("invalid workspace")
var errWorkspaceStoreFull = errors.New("workspace store full")
var errWorkspaceStoreUnavailable = errors.New("workspace store unavailable")

type WorkspaceSession struct {
	Realm  string `json:"realm"`
	Server string `json:"server"`
	Name   string `json:"name"`
}

// WorkspaceNode is the closed v1 split grammar. Semantic validation enforces
// the kind-specific field set, so a leaf cannot smuggle split fields and a
// split cannot persist authority-shaped leaf data.
//
// Rollback invariant: Role is persisted in the sibling workspace-metadata.json
// sidecar, NEVER inside workspaces.json, so older releases that strictly reject
// unknown fields in workspaces.json remain 100% rollback-compatible.
type WorkspaceNode struct {
	Kind      string            `json:"kind"`
	Session   *WorkspaceSession `json:"session,omitempty"`
	OnMissing string            `json:"on_missing,omitempty"`
	AliasHint string            `json:"alias_hint,omitempty"`
	Role      string            `json:"role,omitempty"`
	Direction string            `json:"direction,omitempty"`
	Weights   []int             `json:"weights,omitempty"`
	Children  []WorkspaceNode   `json:"children,omitempty"`
}

type WorkspaceRecord struct {
	WorkspaceID    string        `json:"workspace_id"`
	Name           string        `json:"name"`
	NormalizedName string        `json:"normalized_name"`
	Description    string        `json:"description,omitempty"`
	Tags           []string      `json:"tags,omitempty"`
	Revision       uint64        `json:"revision"`
	CreatedAt      time.Time     `json:"created_at"`
	UpdatedAt      time.Time     `json:"updated_at"`
	Tree           WorkspaceNode `json:"tree"`
}

type workspaceStoreFile struct {
	Version    int               `json:"version"`
	Workspaces []WorkspaceRecord `json:"workspaces"`
}

type workspaceLeafRoleWire struct {
	Realm  string `json:"realm"`
	Server string `json:"server"`
	Name   string `json:"name"`
	Role   string `json:"role"`
}

type workspaceMetadataItem struct {
	WorkspaceID string                  `json:"workspace_id"`
	Description string                  `json:"description,omitempty"`
	Tags        []string                `json:"tags,omitempty"`
	LeafRoles   []workspaceLeafRoleWire `json:"leaf_roles,omitempty"`
}

type workspaceMetadataFile struct {
	Version int                     `json:"version"`
	Items   []workspaceMetadataItem `json:"items"`
}

type workspaceStore struct {
	mu            sync.Mutex
	file          *durableFile
	metaFile      *durableFile
	metaHasOnDisk bool
	now           func() time.Time
	newID         func() (string, error)
	records       map[string]WorkspaceRecord
	names         map[string]string
}

func newWorkspaceID() (string, error) {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(value[:]), nil
}

func validWorkspaceID(value string) bool {
	if len(value) != 32 {
		return false
	}
	for _, r := range value {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return false
		}
	}
	return true
}

func workspaceLabel(value string) (string, bool) {
	if value == "" || !utf8.ValidString(value) || strings.TrimSpace(value) != value || utf8.RuneCountInString(value) > workspaceNameMaxRunes {
		return "", false
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return "", false
		}
	}
	return strings.ToLower(value), true
}

func workspaceOptionalText(value string, maxRunes int) bool {
	if value == "" {
		return true
	}
	if !utf8.ValidString(value) || strings.TrimSpace(value) != value || utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return false
		}
	}
	return true
}

func validateWorkspaceTags(tags []string) ([]string, bool) {
	if len(tags) == 0 {
		return nil, true
	}
	if len(tags) > workspaceMaxTags {
		return nil, false
	}
	seen := make(map[string]bool, len(tags))
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		if !workspaceTagRE.MatchString(tag) || seen[tag] {
			return nil, false
		}
		seen[tag] = true
		out = append(out, tag)
	}
	return out, true
}

func validateWorkspaceTree(root WorkspaceNode) error {
	seen := map[string]bool{}
	leaves := 0
	var walk func(WorkspaceNode, int) error
	walk = func(node WorkspaceNode, depth int) error {
		switch node.Kind {
		case "leaf":
			if node.Session == nil || node.Direction != "" || node.Weights != nil || node.Children != nil {
				return errWorkspaceValidation
			}
			if node.OnMissing != "offer" && node.OnMissing != "create" && node.OnMissing != "skip" {
				return errWorkspaceValidation
			}
			for _, value := range []string{node.Session.Realm, node.Session.Server, node.Session.Name} {
				if _, ok := workspaceLabel(value); !ok {
					return errWorkspaceValidation
				}
			}
			if node.AliasHint != "" {
				if _, ok := workspaceLabel(node.AliasHint); !ok {
					return errWorkspaceValidation
				}
			}
			if !workspaceOptionalText(node.Role, workspaceRoleMaxRunes) {
				return errWorkspaceValidation
			}
			leaves++
			if leaves > workspacePaneCap {
				return errWorkspaceValidation
			}
			key := node.Session.Realm + "\x00" + node.Session.Server + "\x00" + node.Session.Name
			if seen[key] {
				return errWorkspaceValidation
			}
			seen[key] = true
			return nil
		case "split":
			if node.Session != nil || node.OnMissing != "" || node.AliasHint != "" || node.Role != "" || (node.Direction != "row" && node.Direction != "column") || depth > workspaceSplitMaxDepth {
				return errWorkspaceValidation
			}
			if len(node.Children) < 2 || len(node.Children) > workspaceSplitMaxChildren || len(node.Weights) != len(node.Children) {
				return errWorkspaceValidation
			}
			for _, weight := range node.Weights {
				if weight < 1 || weight > 100 {
					return errWorkspaceValidation
				}
			}
			for _, child := range node.Children {
				if err := walk(child, depth+1); err != nil {
					return err
				}
			}
			return nil
		default:
			return errWorkspaceValidation
		}
	}
	if err := walk(root, 1); err != nil || leaves == 0 {
		return errWorkspaceValidation
	}
	return nil
}

func cloneWorkspaceNode(node WorkspaceNode) WorkspaceNode {
	copy := node
	if node.Session != nil {
		session := *node.Session
		copy.Session = &session
	}
	copy.Weights = append([]int(nil), node.Weights...)
	if node.Children != nil {
		copy.Children = make([]WorkspaceNode, len(node.Children))
		for i := range node.Children {
			copy.Children[i] = cloneWorkspaceNode(node.Children[i])
		}
	}
	return copy
}

// stripNodeRolesForLegacyFile returns a deep clone with leaf Role cleared so
// workspaces.json remains strictly compatible with v1 decodeStrict readers.
func stripNodeRolesForLegacyFile(node WorkspaceNode, rolesOut *[]workspaceLeafRoleWire) WorkspaceNode {
	copy := node
	if node.Session != nil {
		session := *node.Session
		copy.Session = &session
		if node.Role != "" && rolesOut != nil {
			*rolesOut = append(*rolesOut, workspaceLeafRoleWire{
				Realm:  session.Realm,
				Server: session.Server,
				Name:   session.Name,
				Role:   node.Role,
			})
		}
	}
	copy.Role = ""
	copy.Weights = append([]int(nil), node.Weights...)
	if node.Children != nil {
		copy.Children = make([]WorkspaceNode, len(node.Children))
		for i := range node.Children {
			copy.Children[i] = stripNodeRolesForLegacyFile(node.Children[i], rolesOut)
		}
	}
	return copy
}

func applyLeafRolesToTree(node *WorkspaceNode, byKey map[string]string) {
	if node == nil || len(byKey) == 0 {
		return
	}
	if node.Kind == "leaf" && node.Session != nil {
		if role, ok := byKey[sessionMetadataKey(node.Session.Realm, node.Session.Server, node.Session.Name)]; ok && role != "" {
			node.Role = role
		}
		return
	}
	for i := range node.Children {
		applyLeafRolesToTree(&node.Children[i], byKey)
	}
}

func cloneWorkspaceRecord(record WorkspaceRecord) WorkspaceRecord {
	record.Tree = cloneWorkspaceNode(record.Tree)
	if len(record.Tags) > 0 {
		record.Tags = append([]string(nil), record.Tags...)
	} else {
		record.Tags = nil
	}
	return record
}

func newWorkspaceStore(path string) (*workspaceStore, error) {
	file, err := openDurableFile(path, "workspace store", workspaceStoreMaxBytes, errWorkspaceStoreUnavailable)
	if err != nil {
		return nil, err
	}
	metaPath := filepath.Join(filepath.Dir(path), "workspace-metadata.json")
	metaFile, err := openDurableFile(metaPath, "workspace metadata", workspaceMetadataMaxBytes, errWorkspaceStoreUnavailable)
	if err != nil {
		_ = file.fs.(rootAliasFS).root.Close()
		return nil, err
	}
	store := &workspaceStore{
		file:     file,
		metaFile: metaFile,
		now:      time.Now,
		newID:    newWorkspaceID,
		records:  map[string]WorkspaceRecord{},
		names:    map[string]string{},
	}
	if err := store.load(); err != nil {
		_ = file.fs.(rootAliasFS).root.Close()
		_ = metaFile.fs.(rootAliasFS).root.Close()
		return nil, err
	}
	return store, nil
}

func (store *workspaceStore) load() error {
	data, exists, err := store.file.read()
	if err != nil {
		return err
	}
	if !exists {
		return store.persistLocked()
	}
	var file workspaceStoreFile
	if err := decodeStrict(data, &file); err != nil {
		return fmt.Errorf("invalid workspace store: %w", err)
	}
	if file.Version != workspaceStoreVersion || len(file.Workspaces) > workspaceStoreMaxRecords {
		return errWorkspaceStoreUnavailable
	}
	for _, record := range file.Workspaces {
		normalized, ok := workspaceLabel(record.Name)
		tags, tagsOK := validateWorkspaceTags(record.Tags)
		if !ok || record.NormalizedName != normalized || !validWorkspaceID(record.WorkspaceID) || record.Revision == 0 || record.CreatedAt.IsZero() || record.UpdatedAt.Before(record.CreatedAt) || !workspaceOptionalText(record.Description, workspaceDescriptionMaxRunes) || !tagsOK || validateWorkspaceTree(record.Tree) != nil {
			return errWorkspaceStoreUnavailable
		}
		record.Tags = tags
		if _, duplicate := store.records[record.WorkspaceID]; duplicate || store.names[normalized] != "" {
			return errWorkspaceStoreUnavailable
		}
		record = cloneWorkspaceRecord(record)
		store.records[record.WorkspaceID] = record
		store.names[normalized] = record.WorkspaceID
	}
	if store.metaFile != nil {
		metaBytes, metaExists, metaErr := store.metaFile.read()
		if metaErr != nil {
			return metaErr
		}
		if metaExists {
			store.metaHasOnDisk = true
			var mf workspaceMetadataFile
			if err := decodeStrict(metaBytes, &mf); err != nil || mf.Version != workspaceMetadataVersion || len(mf.Items) > workspaceStoreMaxRecords {
				return errWorkspaceStoreUnavailable
			}
			seenMeta := map[string]bool{}
			for _, item := range mf.Items {
				tags, tagsOK := validateWorkspaceTags(item.Tags)
				if !validWorkspaceID(item.WorkspaceID) || seenMeta[item.WorkspaceID] || !workspaceOptionalText(item.Description, workspaceDescriptionMaxRunes) || !tagsOK || len(item.LeafRoles) > workspacePaneCap {
					return errWorkspaceStoreUnavailable
				}
				seenMeta[item.WorkspaceID] = true
				roleByKey := map[string]string{}
				for _, lr := range item.LeafRoles {
					if !validSessionMetadataTarget(lr.Realm, lr.Server, lr.Name) || lr.Role == "" || !workspaceOptionalText(lr.Role, workspaceRoleMaxRunes) {
						return errWorkspaceStoreUnavailable
					}
					roleByKey[sessionMetadataKey(lr.Realm, lr.Server, lr.Name)] = lr.Role
				}
				rec, ok := store.records[item.WorkspaceID]
				if !ok {
					continue
				}
				if item.Description != "" {
					rec.Description = item.Description
				}
				if len(tags) > 0 {
					rec.Tags = tags
				}
				applyLeafRolesToTree(&rec.Tree, roleByKey)
				store.records[item.WorkspaceID] = rec
			}
		}
	}
	return nil
}

func (store *workspaceStore) persistLocked() error {
	list := make([]WorkspaceRecord, 0, len(store.records))
	metaItems := make([]workspaceMetadataItem, 0, len(store.records))
	for _, record := range store.records {
		var leafRoles []workspaceLeafRoleWire
		legacy := WorkspaceRecord{
			WorkspaceID:    record.WorkspaceID,
			Name:           record.Name,
			NormalizedName: record.NormalizedName,
			Revision:       record.Revision,
			CreatedAt:      record.CreatedAt,
			UpdatedAt:      record.UpdatedAt,
			Tree:           stripNodeRolesForLegacyFile(record.Tree, &leafRoles),
		}
		list = append(list, legacy)
		if record.Description != "" || len(record.Tags) > 0 || len(leafRoles) > 0 {
			sort.Slice(leafRoles, func(i, j int) bool {
				return sessionMetadataKey(leafRoles[i].Realm, leafRoles[i].Server, leafRoles[i].Name) <
					sessionMetadataKey(leafRoles[j].Realm, leafRoles[j].Server, leafRoles[j].Name)
			})
			metaItems = append(metaItems, workspaceMetadataItem{
				WorkspaceID: record.WorkspaceID,
				Description: record.Description,
				Tags:        append([]string(nil), record.Tags...),
				LeafRoles:   leafRoles,
			})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].WorkspaceID < list[j].WorkspaceID })
	sort.Slice(metaItems, func(i, j int) bool { return metaItems[i].WorkspaceID < metaItems[j].WorkspaceID })

	data, err := json.Marshal(workspaceStoreFile{Version: workspaceStoreVersion, Workspaces: list})
	if err != nil {
		return err
	}
	if store.file.maxBytes > 0 && len(data) > store.file.maxBytes {
		return errWorkspaceStoreFull
	}
	writeMeta := store.metaFile != nil && (len(metaItems) > 0 || store.metaHasOnDisk)
	var metaData []byte
	if writeMeta {
		metaData, err = json.Marshal(workspaceMetadataFile{Version: workspaceMetadataVersion, Items: metaItems})
		if err != nil {
			return err
		}
		if store.metaFile.maxBytes > 0 && len(metaData) > store.metaFile.maxBytes {
			return errWorkspaceStoreFull
		}
	}
	var prevMeta []byte
	hadPrevMeta := false
	if writeMeta && store.metaHasOnDisk {
		if existing, exists, readErr := store.metaFile.read(); readErr == nil && exists {
			prevMeta = existing
			hadPrevMeta = true
		}
	}
	if writeMeta {
		if err := store.metaFile.write(metaData); err != nil {
			if errors.Is(err, errStoreOversized) {
				return errWorkspaceStoreFull
			}
			return err
		}
		store.metaHasOnDisk = true
	}
	if err := store.file.write(data); err != nil {
		if writeMeta && hadPrevMeta && store.metaFile.fault == nil {
			_ = store.metaFile.write(prevMeta)
		}
		if errors.Is(err, errStoreOversized) {
			return errWorkspaceStoreFull
		}
		return err
	}
	return nil
}

func (store *workspaceStore) availableLocked() error {
	if store.file.fault != nil {
		return store.file.fault
	}
	if store.metaFile != nil && store.metaFile.fault != nil {
		return store.metaFile.fault
	}
	return nil
}

func (store *workspaceStore) list() ([]WorkspaceRecord, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	if err := store.availableLocked(); err != nil {
		return nil, err
	}
	list := make([]WorkspaceRecord, 0, len(store.records))
	for _, record := range store.records {
		list = append(list, cloneWorkspaceRecord(record))
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].NormalizedName == list[j].NormalizedName {
			return list[i].WorkspaceID < list[j].WorkspaceID
		}
		return list[i].NormalizedName < list[j].NormalizedName
	})
	return list, nil
}

func (store *workspaceStore) create(name string, tree WorkspaceNode) (WorkspaceRecord, error) {
	return store.createWithMeta(name, "", nil, tree)
}

func (store *workspaceStore) createWithMeta(name, description string, tags []string, tree WorkspaceNode) (WorkspaceRecord, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	if err := store.availableLocked(); err != nil {
		return WorkspaceRecord{}, err
	}
	normalized, ok := workspaceLabel(name)
	cleanTags, tagsOK := validateWorkspaceTags(tags)
	if !ok || !workspaceOptionalText(description, workspaceDescriptionMaxRunes) || !tagsOK || validateWorkspaceTree(tree) != nil {
		return WorkspaceRecord{}, errWorkspaceValidation
	}
	if id := store.names[normalized]; id != "" {
		return cloneWorkspaceRecord(store.records[id]), errWorkspaceConflict
	}
	if len(store.records) >= workspaceStoreMaxRecords {
		return WorkspaceRecord{}, errWorkspaceStoreFull
	}
	var id string
	for tries := 0; tries < 16; tries++ {
		candidate, err := store.newID()
		if err != nil {
			return WorkspaceRecord{}, err
		}
		if validWorkspaceID(candidate) && store.records[candidate].WorkspaceID == "" {
			id = candidate
			break
		}
	}
	if id == "" {
		return WorkspaceRecord{}, errWorkspaceStoreUnavailable
	}
	now := store.now().UTC()
	record := WorkspaceRecord{
		WorkspaceID:    id,
		Name:           name,
		NormalizedName: normalized,
		Description:    description,
		Tags:           cleanTags,
		Revision:       1,
		CreatedAt:      now,
		UpdatedAt:      now,
		Tree:           cloneWorkspaceNode(tree),
	}
	store.records[id], store.names[normalized] = record, id
	if err := store.persistLocked(); err != nil {
		if store.availableLocked() == nil {
			delete(store.records, id)
			delete(store.names, normalized)
		}
		return WorkspaceRecord{}, err
	}
	return cloneWorkspaceRecord(record), nil
}

func (store *workspaceStore) update(id, name string, tree WorkspaceNode, revision uint64) (WorkspaceRecord, error) {
	return store.updateWithMeta(id, name, nil, nil, tree, revision)
}

func (store *workspaceStore) updateWithMeta(id, name string, description *string, tags *[]string, tree WorkspaceNode, revision uint64) (WorkspaceRecord, error) {
	return store.updateWithMetaAuthorized(id, name, description, tags, tree, revision, nil)
}

func (store *workspaceStore) updateWithMetaAuthorized(id, name string, description *string, tags *[]string, tree WorkspaceNode, revision uint64, allow func(WorkspaceRecord) bool) (WorkspaceRecord, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	if err := store.availableLocked(); err != nil {
		return WorkspaceRecord{}, err
	}
	current, ok := store.records[id]
	if !ok {
		return WorkspaceRecord{}, errWorkspaceNotFound
	}
	if allow != nil && !allow(current) {
		return WorkspaceRecord{}, errWorkspaceNotFound
	}
	if current.Revision != revision {
		return cloneWorkspaceRecord(current), errWorkspaceConflict
	}
	normalized, valid := workspaceLabel(name)
	nextDesc := current.Description
	if description != nil {
		nextDesc = *description
	}
	nextTags := current.Tags
	if tags != nil {
		nextTags = *tags
	}
	cleanTags, tagsOK := validateWorkspaceTags(nextTags)
	if !valid || !workspaceOptionalText(nextDesc, workspaceDescriptionMaxRunes) || !tagsOK || validateWorkspaceTree(tree) != nil {
		return WorkspaceRecord{}, errWorkspaceValidation
	}
	if owner := store.names[normalized]; owner != "" && owner != id {
		return cloneWorkspaceRecord(store.records[owner]), errWorkspaceConflict
	}
	next := current
	next.Name, next.NormalizedName, next.Description, next.Tags, next.Revision, next.UpdatedAt, next.Tree = name, normalized, nextDesc, cleanTags, revision+1, store.now().UTC(), cloneWorkspaceNode(tree)
	delete(store.names, current.NormalizedName)
	store.records[id], store.names[normalized] = next, id
	if err := store.persistLocked(); err != nil {
		if store.availableLocked() == nil {
			store.records[id] = current
			if normalized != current.NormalizedName {
				delete(store.names, normalized)
			}
			store.names[current.NormalizedName] = id
		}
		return WorkspaceRecord{}, err
	}
	return cloneWorkspaceRecord(next), nil
}

func (store *workspaceStore) delete(id string, revision uint64) (WorkspaceRecord, error) {
	return store.deleteAuthorized(id, revision, nil)
}

func (store *workspaceStore) deleteAuthorized(id string, revision uint64, allow func(WorkspaceRecord) bool) (WorkspaceRecord, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	if err := store.availableLocked(); err != nil {
		return WorkspaceRecord{}, err
	}
	current, ok := store.records[id]
	if !ok {
		return WorkspaceRecord{}, errWorkspaceNotFound
	}
	if allow != nil && !allow(current) {
		return WorkspaceRecord{}, errWorkspaceNotFound
	}
	if current.Revision != revision {
		return cloneWorkspaceRecord(current), errWorkspaceConflict
	}
	delete(store.records, id)
	delete(store.names, current.NormalizedName)
	if err := store.persistLocked(); err != nil {
		if store.availableLocked() == nil {
			store.records[id], store.names[current.NormalizedName] = current, id
		}
		return WorkspaceRecord{}, err
	}
	return cloneWorkspaceRecord(current), nil
}

func workspaceTreeHasSession(node WorkspaceNode, realm, server, name string) bool {
	if node.Kind == "leaf" && node.Session != nil {
		return node.Session.Realm == realm && node.Session.Server == server && node.Session.Name == name
	}
	for _, child := range node.Children {
		if workspaceTreeHasSession(child, realm, server, name) {
			return true
		}
	}
	return false
}

func rewriteWorkspaceTreeSession(node *WorkspaceNode, realm, server, oldName, newName string) bool {
	if node == nil {
		return false
	}
	if node.Kind == "leaf" && node.Session != nil {
		if node.Session.Realm == realm && node.Session.Server == server && node.Session.Name == oldName {
			node.Session.Name = newName
			return true
		}
		return false
	}
	changed := false
	for i := range node.Children {
		if rewriteWorkspaceTreeSession(&node.Children[i], realm, server, oldName, newName) {
			changed = true
		}
	}
	return changed
}

// renameSession updates every saved workspace that references
// (realm, server, oldName) to point to newName in one atomic persist.
// Workspaces that already contain a leaf named newName are left untouched and
// returned in skipped so a rename can never silently drop or duplicate a pane.
func (store *workspaceStore) renameSession(realm, server, oldName, newName string) ([]WorkspaceRecord, []WorkspaceRecord, error) {
	if store == nil {
		return nil, nil, errWorkspaceStoreUnavailable
	}
	if oldName == newName {
		return nil, nil, nil
	}
	for _, v := range []string{realm, server, oldName, newName} {
		if _, ok := workspaceLabel(v); !ok {
			return nil, nil, errWorkspaceValidation
		}
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if err := store.availableLocked(); err != nil {
		return nil, nil, err
	}
	now := store.now().UTC()
	prev := make(map[string]WorkspaceRecord)
	var updated []WorkspaceRecord
	var skipped []WorkspaceRecord
	for id, record := range store.records {
		if !workspaceTreeHasSession(record.Tree, realm, server, oldName) {
			continue
		}
		if workspaceTreeHasSession(record.Tree, realm, server, newName) {
			skipped = append(skipped, cloneWorkspaceRecord(record))
			continue
		}
		next := cloneWorkspaceRecord(record)
		if !rewriteWorkspaceTreeSession(&next.Tree, realm, server, oldName, newName) {
			continue
		}
		if validateWorkspaceTree(next.Tree) != nil {
			skipped = append(skipped, cloneWorkspaceRecord(record))
			continue
		}
		next.Revision++
		next.UpdatedAt = now
		prev[id] = record
		store.records[id] = next
		updated = append(updated, cloneWorkspaceRecord(next))
	}
	if len(updated) > 0 {
		if err := store.persistLocked(); err != nil {
			if store.availableLocked() == nil {
				for id, oldRec := range prev {
					store.records[id] = oldRec
				}
			}
			return nil, nil, err
		}
	}
	sortWorkspaceRecords := func(list []WorkspaceRecord) {
		sort.Slice(list, func(i, j int) bool {
			if list[i].NormalizedName == list[j].NormalizedName {
				return list[i].WorkspaceID < list[j].WorkspaceID
			}
			return list[i].NormalizedName < list[j].NormalizedName
		})
	}
	sortWorkspaceRecords(updated)
	sortWorkspaceRecords(skipped)
	return updated, skipped, nil
}
