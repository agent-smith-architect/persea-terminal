package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	reviewBrokerRPCTimeout  = 15 * time.Second
	reviewBrokerMaxResponse = 4 << 20
	reviewBrokerMaxMutate   = 512 * 1024
)

func (s *Server) reviewRealms() []string {
	realms := make([]string, 0, len(s.cfg.Realms))
	for _, r := range s.cfg.Realms {
		if r.FileBrowser && r.Reviews {
			realms = append(realms, r.Name)
		}
	}
	return realms
}

func (s *Server) reviewRealmByName(name string) (config.Realm, bool) {
	for _, r := range s.cfg.Realms {
		if r.Name == name && r.FileBrowser && r.Reviews {
			return r, true
		}
	}
	return config.Realm{}, false
}

func readReviewBrokerStream(ctx context.Context, s *Server, realm config.Realm, req proto.Control, body []byte) ([]byte, string) {
	conn, err := s.dialFileBroker(ctx, realm, req)
	if err != nil {
		return nil, proto.FileErrorIO
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(reviewBrokerRPCTimeout))

	if req.Type == proto.ControlReviewMutate {
		const chunkSize = 32 * 1024
		for off := 0; off < len(body); off += chunkSize {
			end := min(off+chunkSize, len(body))
			if err := proto.WriteFrame(conn, proto.FrameData, body[off:end]); err != nil {
				return nil, proto.FileErrorIO
			}
		}
		if err := writeControl(conn, proto.Control{Type: proto.ControlReviewMutateEnd}); err != nil {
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
			if buf.Len()+len(frame.Payload) > reviewBrokerMaxResponse {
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
		if ctrl.Type == proto.ControlReviewDone {
			return buf.Bytes(), ""
		}
		return nil, proto.FileErrorIO
	}
}

func parseIfMatchRevision(raw string) (*uint64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, true
	}
	s = strings.TrimPrefix(s, "W/")
	s = strings.Trim(s, `"`)
	s = strings.TrimPrefix(s, "rev-")
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return nil, false
	}
	return &v, true
}

func writeReviewAPIError(w http.ResponseWriter, code string) {
	status := http.StatusBadRequest
	msg := "review request failed"
	switch code {
	case proto.FileErrorReviewsDisabled, proto.FileErrorDisabled:
		status = http.StatusNotFound
		msg = "reviews are disabled for this realm"
	case proto.FileErrorOutsideRoots:
		status = http.StatusForbidden
		msg = "path is outside configured roots"
	case proto.FileErrorNotFound, proto.FileErrorReviewNotFound:
		status = http.StatusNotFound
		msg = "file or review thread not found"
	case proto.FileErrorReviewConflict:
		status = http.StatusPreconditionFailed
		msg = "review revision conflict"
	case proto.FileErrorSourceChanged:
		status = http.StatusConflict
		msg = "source file changed"
	case proto.FileErrorInvalidPath, proto.FileErrorReviewInvalid, proto.FileErrorNotAFile:
		status = http.StatusBadRequest
		msg = "invalid review request"
	case proto.FileErrorPermissionDenied:
		status = http.StatusForbidden
		msg = "permission denied"
	default:
		status = http.StatusBadGateway
		msg = "review service unavailable"
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":  code,
		"error": msg,
	})
}

// --- Browser-facing HTTP endpoints (Tailscale + Same-Origin + CSRF) ---

func (s *Server) getFileReviews(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "path": true, "critic": true}) {
		writeReviewAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realmName := r.URL.Query().Get("realm")
	reqPath := r.URL.Query().Get("path")
	if realmName == "" || reqPath == "" {
		writeReviewAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	// If file_browser is enabled on the realm but reviews are opted out, return
	// a clean 200 {enabled:false} so browsers fall back to local-only mode without 404 noise.
	realm, ok := s.reviewRealmByName(realmName)
	if !ok {
		if _, fbOK := s.fileBrowserRealmByName(realmName); fbOK {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_ = json.NewEncoder(w).Encode(proto.ReviewGetResponse{Enabled: false, Realm: realmName})
			return
		}
		writeReviewAPIError(w, proto.FileErrorDisabled)
		return
	}
	mode := ""
	if r.URL.Query().Get("critic") == "1" {
		mode = "critic"
	}
	ctx, cancel := context.WithTimeout(r.Context(), reviewBrokerRPCTimeout)
	defer cancel()
	raw, code := readReviewBrokerStream(ctx, s, realm, proto.Control{
		Type:     proto.ControlReviewGet,
		FilePath: reqPath,
		Mode:     mode,
	}, nil)
	if code != "" {
		writeReviewAPIError(w, code)
		return
	}
	var payload proto.ReviewGetResponse
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeReviewAPIError(w, proto.FileErrorIO)
		return
	}
	if payload.Document != nil {
		w.Header().Set("ETag", fmt.Sprintf(`"rev-%d"`, payload.Document.Revision))
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (s *Server) listFileReviews(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "path": true, "open": true}) {
		writeReviewAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realmName := r.URL.Query().Get("realm")
	realm, ok := s.reviewRealmByName(realmName)
	if !ok {
		writeReviewAPIError(w, proto.FileErrorReviewsDisabled)
		return
	}
	mode := "all"
	if r.URL.Query().Get("open") == "1" {
		mode = "open"
	}
	ctx, cancel := context.WithTimeout(r.Context(), reviewBrokerRPCTimeout)
	defer cancel()
	raw, code := readReviewBrokerStream(ctx, s, realm, proto.Control{
		Type:     proto.ControlReviewList,
		FilePath: r.URL.Query().Get("path"),
		Mode:     mode,
	}, nil)
	if code != "" {
		writeReviewAPIError(w, code)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

type browserReviewMutateEnvelope struct {
	Realm            string                   `json:"realm"`
	Path             string                   `json:"path"`
	Action           string                   `json:"action"`
	OpID             string                   `json:"op_id"`
	ExpectedRevision *uint64                  `json:"expected_revision,omitempty"`
	ThreadID         string                   `json:"thread_id,omitempty"`
	Anchor           *proto.ReviewAnchor      `json:"anchor,omitempty"`
	SourceSpan       *proto.ReviewSourceSpan  `json:"source_span,omitempty"`
	Comment          string                   `json:"comment,omitempty"`
	Suggestion       *string                  `json:"suggestion,omitempty"`
	ClearSuggestion  bool                     `json:"clear_suggestion,omitempty"`
	Body             string                   `json:"body,omitempty"`
	ImportItems      []proto.ReviewImportItem `json:"import_items,omitempty"`
}

func (s *Server) mutateFileReviews(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	operatorID, ok := s.preferencesIdentity(w, r)
	if !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, reviewBrokerMaxMutate+1))
	if err != nil || len(rawBody) == 0 || len(rawBody) > reviewBrokerMaxMutate {
		writeReviewAPIError(w, proto.FileErrorReviewInvalid)
		return
	}
	var env browserReviewMutateEnvelope
	dec := json.NewDecoder(bytes.NewReader(rawBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&env); err != nil {
		writeReviewAPIError(w, proto.FileErrorReviewInvalid)
		return
	}
	realm, ok := s.reviewRealmByName(env.Realm)
	if !ok {
		writeReviewAPIError(w, proto.FileErrorReviewsDisabled)
		return
	}
	expRev := env.ExpectedRevision
	if ifMatch := r.Header.Get("If-Match"); ifMatch != "" {
		parsed, valid := parseIfMatchRevision(ifMatch)
		if !valid {
			writeReviewAPIError(w, proto.FileErrorReviewInvalid)
			return
		}
		expRev = parsed
	}
	// Require strong revision precondition on replacing/destructive mutations.
	if (env.Action == "revise" || env.Action == "delete") && expRev == nil {
		writeReviewAPIError(w, proto.FileErrorReviewConflict)
		return
	}

	// Never trust caller-supplied actor identity; derive from authenticated operator.
	brokerReq := proto.ReviewMutateRequest{
		Path:             env.Path,
		Action:           env.Action,
		OpID:             env.OpID,
		ExpectedRevision: expRev,
		Actor: proto.ReviewActor{
			ActorType: "operator",
			ActorID:   operatorID,
		},
		ThreadID:        env.ThreadID,
		Anchor:          env.Anchor,
		SourceSpan:      env.SourceSpan,
		Comment:         env.Comment,
		Suggestion:      env.Suggestion,
		ClearSuggestion: env.ClearSuggestion,
		Body:            env.Body,
		ImportItems:     env.ImportItems,
	}
	payloadBytes, err := json.Marshal(brokerReq)
	if err != nil || len(payloadBytes) > reviewBrokerMaxMutate {
		writeReviewAPIError(w, proto.FileErrorReviewInvalid)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), reviewBrokerRPCTimeout)
	defer cancel()
	rawResp, code := readReviewBrokerStream(ctx, s, realm, proto.Control{
		Type:  proto.ControlReviewMutate,
		Bytes: len(payloadBytes),
	}, payloadBytes)
	if code != "" {
		writeReviewAPIError(w, code)
		return
	}
	var out proto.ReviewMutateResponse
	if err := json.Unmarshal(rawResp, &out); err != nil {
		writeReviewAPIError(w, proto.FileErrorIO)
		return
	}
	status := http.StatusOK
	if out.ErrorCode != "" {
		switch out.ErrorCode {
		case proto.FileErrorReviewConflict:
			status = http.StatusPreconditionFailed
		case proto.FileErrorSourceChanged:
			status = http.StatusConflict
		case proto.FileErrorReviewNotFound:
			status = http.StatusNotFound
		default:
			status = http.StatusBadRequest
		}
	}
	if out.Document != nil {
		w.Header().Set("ETag", fmt.Sprintf(`"rev-%d"`, out.Document.Revision))
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(rawResp)
}

// --- Agent API Review Routes (/api/agent/v1/reviews...) ---

// agentMayAccessReviewRealm prevents a separately-trusted automation UID
// (e.g. a secondary broker realm user) from reading another realm's source
// files via review CriticMarkup export. The front-owning operator UID may
// inspect all configured realms; other allowed UIDs are confined to realms
// whose BrokerUID matches their kernel SO_PEERCRED UID.
func (s *Server) agentMayAccessReviewRealm(r *http.Request, realm config.Realm) bool {
	peer, ok := agentPeerFromContext(r.Context())
	if !ok {
		return false
	}
	if peer.uid == uint32(os.Geteuid()) {
		return true
	}
	return realm.BrokerUIDConfigured && peer.uid == realm.BrokerUID
}

func (s *Server) resolveAgentReviewRealm(ctx context.Context, r *http.Request, realmName, filePath string) (config.Realm, *proto.ReviewGetResponse, string, int) {
	if realmName != "" {
		rm, ok := s.reviewRealmByName(realmName)
		if !ok {
			return config.Realm{}, nil, "reviews are disabled for realm " + realmName, http.StatusNotFound
		}
		if !s.agentMayAccessReviewRealm(r, rm) {
			return config.Realm{}, nil, "caller UID is not authorized for realm " + realmName, http.StatusForbidden
		}
		return rm, nil, "", 0
	}
	var enabled []config.Realm
	for _, rm := range s.cfg.Realms {
		if rm.FileBrowser && rm.Reviews && s.agentMayAccessReviewRealm(r, rm) {
			enabled = append(enabled, rm)
		}
	}
	if len(enabled) == 0 {
		return config.Realm{}, nil, "reviews are not enabled for caller UID on any realm", http.StatusNotFound
	}
	if len(enabled) == 1 {
		return enabled[0], nil, "", 0
	}
	// Multiple review-enabled realms: probe each for existing threads on filePath.
	type hit struct {
		realm config.Realm
		resp  *proto.ReviewGetResponse
	}
	var withThreads []hit
	var authorized []hit
	for _, rm := range enabled {
		raw, code := readReviewBrokerStream(ctx, s, rm, proto.Control{
			Type:     proto.ControlReviewGet,
			FilePath: filePath,
		}, nil)
		if code != "" {
			continue
		}
		var docResp proto.ReviewGetResponse
		if err := json.Unmarshal(raw, &docResp); err != nil {
			continue
		}
		authorized = append(authorized, hit{realm: rm, resp: &docResp})
		if docResp.Document != nil && len(docResp.Document.Threads) > 0 {
			withThreads = append(withThreads, hit{realm: rm, resp: &docResp})
		}
	}
	if len(withThreads) == 1 {
		return withThreads[0].realm, withThreads[0].resp, "", 0
	}
	if len(withThreads) > 1 {
		names := make([]string, 0, len(withThreads))
		for _, h := range withThreads {
			names = append(names, h.realm.Name)
		}
		return config.Realm{}, nil, "reviews exist in multiple realms (" + strings.Join(names, ", ") + "); pass --realm", http.StatusConflict
	}
	if len(authorized) == 1 {
		return authorized[0].realm, authorized[0].resp, "", 0
	}
	if len(authorized) > 1 {
		return authorized[0].realm, authorized[0].resp, "", 0
	}
	return config.Realm{}, nil, "path not found or outside configured roots", http.StatusNotFound
}

func (s *Server) agentListReviews(w http.ResponseWriter, r *http.Request) {
	realmName := r.URL.Query().Get("realm")
	filterPath := r.URL.Query().Get("path")
	openOnly := r.URL.Query().Get("open") == "1" || r.URL.Query().Get("open") == "true"
	mode := "all"
	if openOnly {
		mode = "open"
	}

	var targets []config.Realm
	if realmName != "" {
		rm, ok := s.reviewRealmByName(realmName)
		if !ok {
			writeAgentError(w, http.StatusNotFound, "reviews_disabled", "reviews disabled for realm")
			return
		}
		if !s.agentMayAccessReviewRealm(r, rm) {
			writeAgentError(w, http.StatusForbidden, "realm_forbidden", "caller UID is not authorized for realm")
			return
		}
		targets = []config.Realm{rm}
	} else {
		for _, rm := range s.cfg.Realms {
			if rm.FileBrowser && rm.Reviews && s.agentMayAccessReviewRealm(r, rm) {
				targets = append(targets, rm)
			}
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), reviewBrokerRPCTimeout)
	defer cancel()
	all := make([]proto.ReviewDocSummary, 0)
	var listErrors []string
	partial := false
	succeeded := 0
	for _, rm := range targets {
		raw, code := readReviewBrokerStream(ctx, s, rm, proto.Control{
			Type:     proto.ControlReviewList,
			FilePath: filterPath,
			Mode:     mode,
		}, nil)
		if code != "" {
			listErrors = append(listErrors, fmt.Sprintf("%s: %s", rm.Name, code))
			continue
		}
		var res proto.ReviewListResponse
		if err := json.Unmarshal(raw, &res); err != nil {
			listErrors = append(listErrors, fmt.Sprintf("%s: invalid broker payload", rm.Name))
			continue
		}
		succeeded++
		all = append(all, res.Items...)
		if res.Partial {
			partial = true
		}
		for _, e := range res.Errors {
			listErrors = append(listErrors, fmt.Sprintf("%s: %s", rm.Name, e))
		}
	}
	if len(targets) > 0 && succeeded == 0 {
		writeAgentError(w, http.StatusBadGateway, "broker_error", strings.Join(listErrors, "; "))
		return
	}
	payload := map[string]any{"items": all}
	if partial || len(listErrors) > 0 {
		if len(listErrors) > 0 {
			payload["errors"] = listErrors
		}
		payload["partial"] = true
	}
	writeAgentJSON(w, http.StatusOK, payload)
}

func (s *Server) agentGetReviewDoc(w http.ResponseWriter, r *http.Request) {
	realmName := r.URL.Query().Get("realm")
	filePath := r.URL.Query().Get("path")
	format := r.URL.Query().Get("format")
	if filePath == "" {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "path query parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), reviewBrokerRPCTimeout)
	defer cancel()
	realm, cached, errMsg, errStatus := s.resolveAgentReviewRealm(ctx, r, realmName, filePath)
	if errStatus != 0 {
		writeAgentError(w, errStatus, "review_lookup_failed", errMsg)
		return
	}
	var docResp proto.ReviewGetResponse
	if cached != nil && format != "critic" {
		docResp = *cached
	} else {
		mode := ""
		if format == "critic" {
			mode = "critic"
		}
		raw, code := readReviewBrokerStream(ctx, s, realm, proto.Control{
			Type:     proto.ControlReviewGet,
			FilePath: filePath,
			Mode:     mode,
		}, nil)
		if code != "" {
			writeAgentError(w, http.StatusNotFound, code, "review lookup failed")
			return
		}
		if err := json.Unmarshal(raw, &docResp); err != nil {
			writeAgentError(w, http.StatusBadGateway, "broker_error", "invalid broker review payload")
			return
		}
	}
	writeAgentJSON(w, http.StatusOK, docResp)
}

type agentReviewActionRequest struct {
	Realm            string  `json:"realm,omitempty"`
	Path             string  `json:"path"`
	ThreadID         string  `json:"thread_id"`
	Body             string  `json:"body,omitempty"`
	DisplayName      string  `json:"display_name,omitempty"`
	OpID             string  `json:"op_id,omitempty"`
	ExpectedRevision *uint64 `json:"expected_revision,omitempty"`
}

func (s *Server) handleAgentReviewAction(action string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rawBody, err := io.ReadAll(io.LimitReader(r.Body, 64*1024+1))
		if err != nil || len(rawBody) == 0 || len(rawBody) > 64*1024 {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "request body invalid or too large")
			return
		}
		var req agentReviewActionRequest
		dec := json.NewDecoder(bytes.NewReader(rawBody))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		if req.Path == "" || req.ThreadID == "" {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "path and thread_id are required")
			return
		}
		opID := strings.TrimSpace(req.OpID)
		if opID == "" {
			opID = fmt.Sprintf("agent-%d", time.Now().UnixNano())
		}
		ctx, cancel := context.WithTimeout(r.Context(), reviewBrokerRPCTimeout)
		defer cancel()
		realm, _, errMsg, errStatus := s.resolveAgentReviewRealm(ctx, r, req.Realm, req.Path)
		if errStatus != 0 {
			writeAgentError(w, errStatus, "review_lookup_failed", errMsg)
			return
		}
		brokerReq := proto.ReviewMutateRequest{
			Path:             req.Path,
			Action:           action,
			OpID:             opID,
			ExpectedRevision: req.ExpectedRevision,
			Actor: proto.ReviewActor{
				ActorType:   "agent",
				ActorID:     agentCallerLabel(r),
				DisplayName: strings.TrimSpace(req.DisplayName),
			},
			ThreadID: req.ThreadID,
			Body:     req.Body,
		}
		payloadBytes, err := json.Marshal(brokerReq)
		if err != nil {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "encode error")
			return
		}
		rawResp, code := readReviewBrokerStream(ctx, s, realm, proto.Control{
			Type:  proto.ControlReviewMutate,
			Bytes: len(payloadBytes),
		}, payloadBytes)
		if code != "" {
			writeAgentError(w, http.StatusBadGateway, code, "broker review mutation failed")
			return
		}
		var out proto.ReviewMutateResponse
		if err := json.Unmarshal(rawResp, &out); err != nil {
			writeAgentError(w, http.StatusBadGateway, "broker_error", "invalid broker response")
			return
		}
		status := http.StatusOK
		if out.ErrorCode != "" {
			switch out.ErrorCode {
			case proto.FileErrorReviewConflict:
				status = http.StatusPreconditionFailed
			case proto.FileErrorReviewNotFound:
				status = http.StatusNotFound
			default:
				status = http.StatusBadRequest
			}
		}
		writeAgentJSON(w, status, out)
	}
}
