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
	"strconv"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

// Content-addressed note image assets (`<32hex>.<ext>`) are immutable once
// written; 7 days eliminates backend CPU/disk/IPC churn on repeated Preview
// toggles without retaining potentially sensitive screenshots for a full year.
const noteAssetImmutableCacheControl = "private, max-age=604800, immutable"

func (s *Server) validBrokerNoteAssetPath(realmName, assetName, candidate string) bool {
	if !proto.ValidNoteAssetName(assetName) || candidate == "" || !filepath.IsAbs(candidate) || filepath.Clean(candidate) != candidate {
		return false
	}
	return candidate == filepath.Join(s.effectiveNotesRoot(), realmName, "assets", assetName)
}

func (s *Server) putNoteAsset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if s.cfg.ImageUploadMaxBytes <= 0 {
		writeNoteAPIError(w, proto.FileErrorNotesDisabled)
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
	declared, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || !allowedImageMediaTypes[declared] {
		http.Error(w, "unsupported image type", http.StatusUnsupportedMediaType)
		return
	}

	releaseUpload, admitted := s.admitUpload(r, s.cfg.ImageUploadMaxBytes)
	if !admitted {
		http.Error(w, "too many concurrent uploads", http.StatusTooManyRequests)
		return
	}
	defer releaseUpload()

	s.extendImageTransferDeadlines(w, true, true)
	limited := http.MaxBytesReader(w, r.Body, int64(s.cfg.ImageUploadMaxBytes))
	body, err := io.ReadAll(limited)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "image too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "invalid image body", http.StatusBadRequest)
		}
		return
	}
	if len(body) == 0 {
		http.Error(w, "unsupported image type", http.StatusUnsupportedMediaType)
		return
	}
	sniffed := imageMediaType(body)
	if sniffed == "" || sniffed != declared || !proto.ValidNoteImageDimensions(sniffed, body) {
		http.Error(w, "unsupported image type", http.StatusUnsupportedMediaType)
		return
	}

	raw, code := s.sendNoteAssetToBroker(r.Context(), realm, sniffed, body)
	if code != "" {
		writeNoteAPIError(w, code)
		return
	}
	var res proto.NoteAssetPutResponse
	if err := json.Unmarshal(raw, &res); err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if !proto.ValidNoteAssetName(res.Name) || res.RelPath != "assets/"+res.Name || !s.validBrokerNoteAssetPath(realm.Name, res.Name, res.Path) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if res.Deduplicated {
		w.WriteHeader(http.StatusOK)
	} else {
		w.WriteHeader(http.StatusCreated)
	}
	_ = json.NewEncoder(w).Encode(res)
}

func (s *Server) sendNoteAssetToBroker(ctx context.Context, realm config.Realm, media string, body []byte) ([]byte, string) {
	timeout := s.brokerImageStageDuration()
	rpcCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	conn, err := s.dialFileBroker(rpcCtx, realm, proto.Control{
		Type:      proto.ControlNoteAssetPut,
		MediaType: media,
		Bytes:     len(body),
	})
	if err != nil {
		return nil, proto.FileErrorIO
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	if err := proto.WriteFrame(conn, proto.FrameImage, body); err != nil {
		return nil, proto.FileErrorIO
	}
	var buf bytes.Buffer
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			return nil, proto.FileErrorIO
		}
		if frame.Type == proto.FrameData {
			if buf.Len()+len(frame.Payload) > 64*1024 {
				return nil, proto.FileErrorIO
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

func (s *Server) getNoteAsset(w http.ResponseWriter, r *http.Request) {
	// Default to no-store so 404/error responses are never cached while a
	// background image upload is still in flight.
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")

	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireFileRawFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "name": true}) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realmName := r.URL.Query().Get("realm")
	name := r.URL.Query().Get("name")
	if realmName == "" || !proto.ValidNoteAssetName(name) {
		writeNoteAPIError(w, proto.FileErrorNoteInvalid)
		return
	}
	realm, ok := s.noteRealmByName(realmName)
	if !ok {
		writeNoteAPIError(w, proto.FileErrorNotesDisabled)
		return
	}

	timeout := fileBrowserDownloadTimeout
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(timeout))
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	conn, err := s.dialFileBroker(ctx, realm, proto.Control{
		Type: proto.ControlNoteAssetGet,
		Name: name,
	})
	if err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	first, err := proto.ReadFrame(conn)
	if err != nil || first.Type != proto.FrameControl {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	meta, err := proto.DecodeControl(first.Payload)
	if err != nil {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}
	if meta.Type == proto.ControlFileError {
		writeNoteAPIError(w, meta.Code)
		return
	}
	if meta.Type != proto.ControlNoteAssetMeta || !allowedImageMediaTypes[meta.MediaType] || meta.TotalBytes <= 0 || meta.TotalBytes > int64(proto.MaxImage) {
		writeNoteAPIError(w, proto.FileErrorIO)
		return
	}

	w.Header().Set("Content-Type", meta.MediaType)
	w.Header().Set("Content-Length", strconv.FormatInt(meta.TotalBytes, 10))
	w.Header().Set("Cache-Control", noteAssetImmutableCacheControl)
	// Never attach a per-visitor Set-Cookie header to a cached immutable response.
	w.Header().Del("Set-Cookie")
	w.WriteHeader(http.StatusOK)

	var written int64
	completed := false
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			break
		}
		if frame.Type == proto.FrameData {
			n, werr := w.Write(frame.Payload)
			written += int64(n)
			if werr != nil {
				return
			}
			continue
		}
		if frame.Type == proto.FrameControl {
			ctrl, derr := proto.DecodeControl(frame.Payload)
			if derr == nil && ctrl.Type == proto.ControlNoteAssetDone {
				completed = true
			}
		}
		break
	}
	if !completed || written != meta.TotalBytes {
		panic(http.ErrAbortHandler)
	}
}
