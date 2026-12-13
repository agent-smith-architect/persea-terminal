package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	noteBrokerRPCTimeout  = 15 * time.Second
	noteBrokerMaxResponse = proto.NoteMaxWirePayloadBytes
)

func (s *Server) noteRealms() []string {
	realms := make([]string, 0, len(s.cfg.Realms))
	for _, r := range s.cfg.Realms {
		if r.Notes {
			realms = append(realms, r.Name)
		}
	}
	return realms
}

func (s *Server) noteRealmByName(name string) (config.Realm, bool) {
	for _, r := range s.cfg.Realms {
		if r.Name == name && r.Notes {
			return r, true
		}
	}
	return config.Realm{}, false
}

func (s *Server) effectiveNotesRoot() string {
	if s.cfg.NotesRoot != "" {
		return s.cfg.NotesRoot
	}
	return config.DefaultNotesRoot
}

func (s *Server) validBrokerNotesDir(realmName, candidate string) bool {
	if candidate == "" || !filepath.IsAbs(candidate) || filepath.Clean(candidate) != candidate {
		return false
	}
	return candidate == filepath.Join(s.effectiveNotesRoot(), realmName)
}

func (s *Server) validBrokerNotePath(realmName, noteName, candidate string) bool {
	if !proto.ValidNoteName(noteName) || candidate == "" || !filepath.IsAbs(candidate) || filepath.Clean(candidate) != candidate {
		return false
	}
	return candidate == filepath.Join(s.effectiveNotesRoot(), realmName, noteName)
}

func (s *Server) sanitizeNoteDocPaths(realmName string, doc *proto.NoteDocument) bool {
	if doc == nil {
		return true
	}
	return s.validBrokerNotePath(realmName, doc.Name, doc.Path)
}

func readNoteBrokerStream(ctx context.Context, s *Server, realm config.Realm, req proto.Control, body []byte) ([]byte, string) {
	conn, err := s.dialFileBroker(ctx, realm, req)
	if err != nil {
		return nil, proto.FileErrorIO
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(noteBrokerRPCTimeout))

	if req.Type == proto.ControlNotePut || req.Type == proto.ControlNoteMutate {
		const chunkSize = 32 * 1024
		for off := 0; off < len(body); off += chunkSize {
			end := min(off+chunkSize, len(body))
			if err := proto.WriteFrame(conn, proto.FrameData, body[off:end]); err != nil {
				return nil, proto.FileErrorIO
			}
		}
		endType := proto.ControlNotePutEnd
		if req.Type == proto.ControlNoteMutate {
			endType = proto.ControlNoteMutateEnd
		}
		if err := writeControl(conn, proto.Control{Type: endType}); err != nil {
			return nil, proto.FileErrorIO
		}
	}

	var buf bytes.Buffer
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			return nil, proto.FileErrorIO
		}
		if frame.Type == proto.FrameData {
			if buf.Len()+len(frame.Payload) > noteBrokerMaxResponse {
				return nil, proto.FileErrorTooLarge
			}
			_, _ = buf.Write(frame.Payload)
			continue
		}
		if frame.Type != proto.FrameControl {
			return nil, proto.FileErrorIO
		}
		ctrl, err := proto.DecodeControl(frame.Payload)
		if err != nil {
			return nil, proto.FileErrorIO
		}
		if ctrl.Type == proto.ControlFileError {
			return nil, ctrl.Code
		}
		if ctrl.Type == proto.ControlNoteDone {
			return buf.Bytes(), ""
		}
		return nil, proto.FileErrorIO
	}
}

func parseNoteETag(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", false
	}
	s = strings.TrimPrefix(s, "W/")
	s = strings.Trim(s, `"`)
	if !proto.ValidNoteETag(s) {
		return "", false
	}
	return s, true
}

func parseETagSHA256(raw string) (string, bool) {
	etag, ok := parseNoteETag(raw)
	if !ok {
		return "", false
	}
	return etag[:64], true
}

func noteDocResponseETag(doc *proto.NoteDocument) string {
	if doc == nil {
		return ""
	}
	if proto.ValidNoteETag(doc.ETag) {
		return doc.ETag
	}
	return proto.NoteDocETag(doc.SHA256, doc.Title)
}

func writeNoteAPIError(w http.ResponseWriter, code string) {
	status := http.StatusBadRequest
	msg := "note request failed"
	switch code {
	case proto.FileErrorNotesDisabled, proto.FileErrorDisabled:
		status = http.StatusNotFound
		msg = "notes are disabled for this realm"
	case proto.FileErrorNoteNotFound, proto.FileErrorNotFound:
		status = http.StatusNotFound
		msg = "note not found"
	case proto.FileErrorNoteConflict:
		status = http.StatusPreconditionFailed
		msg = "note changed on disk"
	case proto.FileErrorNoteQuota:
		status = http.StatusInsufficientStorage
		msg = "note storage limit reached"
	case proto.FileErrorTooLarge:
		status = http.StatusRequestEntityTooLarge
		msg = "note exceeds size limit"
	case proto.FileErrorNoteInvalid, proto.FileErrorInvalidPath:
		status = http.StatusBadRequest
		msg = "invalid note request"
	default:
		status = http.StatusBadGateway
		msg = "notes service unavailable"
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":  code,
		"error": msg,
	})
}

func (s *Server) listNotes(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true}) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realmName := r.URL.Query().Get("realm")
	if realmName == "" {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realm, ok := s.noteRealmByName(realmName)
	if !ok {
		writeNoteAPIError(w, proto.FileErrorNotesDisabled)
		return
	}
	raw, code := readNoteBrokerStream(r.Context(), s, realm, proto.Control{Type: proto.ControlNoteList}, nil)
	if code != "" {
		writeNoteAPIError(w, code)
		return
	}
	var res proto.NoteListResponse
	if err := json.Unmarshal(raw, &res); err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if !s.validBrokerNotesDir(realm.Name, res.NotesDir) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	for _, item := range res.Items {
		if !s.validBrokerNotePath(realm.Name, item.Name, item.Path) {
			writeNoteAPIError(w, proto.FileErrorIO)
			return
		}
	}
	res.Realm = realm.Name
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(res)
}

func (s *Server) getNoteDoc(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "name": true}) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realmName := r.URL.Query().Get("realm")
	name := r.URL.Query().Get("name")
	if realmName == "" || !proto.ValidNoteName(name) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realm, ok := s.noteRealmByName(realmName)
	if !ok {
		writeNoteAPIError(w, proto.FileErrorNotesDisabled)
		return
	}
	expectedETag := ""
	if inm := strings.TrimSpace(r.Header.Get("If-None-Match")); inm != "" {
		if etag, valid := parseNoteETag(inm); valid {
			expectedETag = etag
		}
	}
	raw, code := readNoteBrokerStream(r.Context(), s, realm, proto.Control{
		Type:        proto.ControlNoteGet,
		Name:        name,
		ExpectedSHA: expectedETag,
	}, nil)
	if code != "" {
		writeNoteAPIError(w, code)
		return
	}
	var doc proto.NoteDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if !s.sanitizeNoteDocPaths(realm.Name, &doc) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if etag := noteDocResponseETag(&doc); etag != "" {
		doc.ETag = etag
		w.Header().Set("ETag", `"`+etag+`"`)
	}
	if doc.NotModified {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	doc.Realm = realm.Name
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(doc)
}

func (s *Server) putNoteDoc(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "name": true}) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realmName := r.URL.Query().Get("realm")
	name := r.URL.Query().Get("name")
	if realmName == "" || !proto.ValidNoteName(name) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realm, ok := s.noteRealmByName(realmName)
	if !ok {
		writeNoteAPIError(w, proto.FileErrorNotesDisabled)
		return
	}
	ct := r.Header.Get("Content-Type")
	if ct != "" {
		mt, _, err := mime.ParseMediaType(ct)
		if err != nil || (mt != "text/markdown" && mt != "text/plain") {
			writeNoteAPIError(w, proto.FileErrorNoteInvalid)
			return
		}
	}

	ifNoneMatch := strings.TrimSpace(r.Header.Get("If-None-Match"))
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	var mode, expectedSHA string
	switch {
	case ifNoneMatch == "*" && ifMatch == "":
		mode = "create"
	case ifMatch != "" && ifNoneMatch == "":
		sha, valid := parseETagSHA256(ifMatch)
		if !valid {
			writeNoteAPIError(w, proto.FileErrorNoteInvalid)
			return
		}
		mode = "replace"
		expectedSHA = sha
	default:
		// Unconditional PUT is forbidden; callers must send If-None-Match: *
		// or If-Match: "<sha256>".
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, proto.NoteMaxBytes+1))
	if err != nil {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	if len(body) > proto.NoteMaxBytes {
		writeNoteAPIError(w, proto.FileErrorTooLarge)
		return
	}
	if !utf8.Valid(body) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}

	raw, code := readNoteBrokerStream(r.Context(), s, realm, proto.Control{
		Type:        proto.ControlNotePut,
		Name:        name,
		Mode:        mode,
		ExpectedSHA: expectedSHA,
		Bytes:       len(body),
	}, body)
	if code != "" {
		writeNoteAPIError(w, code)
		return
	}
	var res proto.NotePutResponse
	if err := json.Unmarshal(raw, &res); err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if !s.sanitizeNoteDocPaths(realm.Name, res.Document) || !s.sanitizeNoteDocPaths(realm.Name, res.Current) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if res.Document != nil {
		res.Document.Realm = realm.Name
	}
	if res.Current != nil {
		res.Current.Realm = realm.Name
	}
	if res.Conflict {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusPreconditionFailed)
		_ = json.NewEncoder(w).Encode(res)
		return
	}
	if res.Document != nil {
		if etag := noteDocResponseETag(res.Document); etag != "" {
			res.Document.ETag = etag
			w.Header().Set("ETag", `"`+etag+`"`)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	if mode == "create" {
		w.WriteHeader(http.StatusCreated)
	} else {
		w.WriteHeader(http.StatusOK)
	}
	_ = json.NewEncoder(w).Encode(res.Document)
}

func (s *Server) mutateNote(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true}) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realmName := r.URL.Query().Get("realm")
	if realmName == "" {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realm, ok := s.noteRealmByName(realmName)
	if !ok {
		writeNoteAPIError(w, proto.FileErrorNotesDisabled)
		return
	}
	if !jsonContentType(r) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	var req proto.NoteMutateRequest
	if err := decodeBoundedJSON(w, r, proto.NoteMaxMutateBytes, &req); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeNoteAPIError(w, proto.FileErrorTooLarge)
			return
		}
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	if req.Action == "delete" && req.ExpectedSHA == "" {
		if sha, valid := parseETagSHA256(r.Header.Get("If-Match")); valid {
			req.ExpectedSHA = sha
		}
	}
	encoded, err := json.Marshal(req)
	if err != nil || len(encoded) > proto.NoteMaxMutateBytes {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}

	raw, code := readNoteBrokerStream(r.Context(), s, realm, proto.Control{
		Type:  proto.ControlNoteMutate,
		Bytes: len(encoded),
	}, encoded)
	if code != "" {
		writeNoteAPIError(w, code)
		return
	}
	var res proto.NoteMutateResponse
	if err := json.Unmarshal(raw, &res); err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if res.Path != "" && !s.validBrokerNotePath(realm.Name, res.Name, res.Path) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if !s.sanitizeNoteDocPaths(realm.Name, res.Document) || !s.sanitizeNoteDocPaths(realm.Name, res.Current) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if res.Document != nil {
		res.Document.Realm = realm.Name
	}
	if res.Current != nil {
		res.Current.Realm = realm.Name
	}
	w.Header().Set("Content-Type", "application/json")
	if res.Conflict {
		w.WriteHeader(http.StatusPreconditionFailed)
	} else {
		w.WriteHeader(http.StatusOK)
	}
	_ = json.NewEncoder(w).Encode(res)
}
