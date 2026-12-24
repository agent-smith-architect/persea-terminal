package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	fileBrowserRPCTimeout      = 10 * time.Second
	fileBrowserDownloadTimeout = 2 * time.Minute
	fileBrowserMaxListResponse = 4 << 20
)

func (s *Server) fileBrowserRealms() []string {
	realms := make([]string, 0, len(s.cfg.Realms))
	for _, r := range s.cfg.Realms {
		if r.FileBrowser {
			realms = append(realms, r.Name)
		}
	}
	return realms
}

func (s *Server) fileBrowserRealmByName(name string) (config.Realm, bool) {
	for _, r := range s.cfg.Realms {
		if r.Name == name && r.FileBrowser {
			return r, true
		}
	}
	return config.Realm{}, false
}

func requireSameOriginFetchSite(w http.ResponseWriter, r *http.Request) bool {
	sfs := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))
	if sfs != "" && sfs != "same-origin" {
		http.Error(w, "cross-site file request refused", http.StatusForbidden)
		return false
	}
	return true
}

func requireFileRawFetchSite(w http.ResponseWriter, r *http.Request) bool {
	sfs := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))
	if sfs == "" || sfs == "same-origin" {
		return true
	}
	// Allow direct user-initiated top-level document navigation (e.g., reloading
	// an opened PDF tab or bookmarking a download URL) while still refusing
	// cross-site, same-site, iframe/subframe, and non-navigate requests.
	if sfs == "none" && strings.TrimSpace(r.Header.Get("Sec-Fetch-Mode")) == "navigate" {
		dest := strings.TrimSpace(r.Header.Get("Sec-Fetch-Dest"))
		if dest == "" || dest == "document" {
			return true
		}
	}
	http.Error(w, "cross-site file request refused", http.StatusForbidden)
	return false
}

func (s *Server) dialFileBroker(ctx context.Context, realm config.Realm, req proto.Control) (net.Conn, error) {
	conn, err := dialContext(ctx, realm.Socket, realm.BrokerUID)
	if err != nil {
		return nil, err
	}
	if err := hello(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := writeControl(conn, req); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return conn, nil
}

func writeFileAPIError(w http.ResponseWriter, code string) {
	status := http.StatusBadRequest
	msg := "file request failed"
	switch code {
	case proto.FileErrorDisabled:
		status = http.StatusNotFound
		msg = "file browser is disabled for this realm"
	case proto.FileErrorOutsideRoots:
		status = http.StatusForbidden
		msg = "path is outside configured roots"
	case proto.FileErrorNotFound:
		status = http.StatusNotFound
		msg = "file or directory not found"
	case proto.FileErrorNotAFile:
		status = http.StatusBadRequest
		msg = "path is not a regular file"
	case proto.FileErrorNotADirectory:
		status = http.StatusBadRequest
		msg = "path is not a directory"
	case proto.FileErrorPermissionDenied:
		status = http.StatusForbidden
		msg = "permission denied"
	case proto.FileErrorTooLarge:
		status = http.StatusRequestEntityTooLarge
		msg = "file exceeds configured size limit"
	case proto.FileErrorInvalidPath:
		status = http.StatusBadRequest
		msg = "invalid file path"
	case proto.FileErrorConflict:
		status = http.StatusPreconditionFailed
		msg = "file changed since it was opened"
	case proto.FileErrorNotText:
		status = http.StatusUnsupportedMediaType
		msg = "file is not UTF-8 text"
	case proto.FileErrorCapacity:
		status = http.StatusInsufficientStorage
		msg = "file staging space is full"
	default:
		status = http.StatusBadGateway
		msg = "file operation unavailable"
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":  code,
		"error": msg,
	})
}

func singleAllowedQuery(r *http.Request, allowed map[string]bool) bool {
	for k, vals := range r.URL.Query() {
		if !allowed[k] || len(vals) != 1 {
			return false
		}
	}
	return true
}

func safeAttachmentFilename(name string) string {
	base := path.Base(strings.ReplaceAll(name, "\\", "/"))
	if base == "" || base == "." || base == "/" {
		return "download"
	}
	var ascii strings.Builder
	for _, r := range base {
		if r < 0x20 || r == 0x7f || r == '"' || r == '\\' || r == '/' || r == ';' {
			ascii.WriteByte('_')
			continue
		}
		if r <= 0x7e && !unicode.IsControl(r) {
			ascii.WriteRune(r)
		} else {
			ascii.WriteByte('_')
		}
	}
	clean := strings.TrimSpace(ascii.String())
	if clean == "" {
		clean = "download"
	}
	return clean
}

func contentDispositionAttachment(name string) string {
	ascii := safeAttachmentFilename(name)
	encoded := url.PathEscape(path.Base(name))
	if encoded != "" && encoded != ascii {
		return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, ascii, encoded)
	}
	return fmt.Sprintf(`attachment; filename="%s"`, ascii)
}

func contentDispositionInline(name string) string {
	ascii := safeAttachmentFilename(name)
	encoded := url.PathEscape(path.Base(name))
	if encoded != "" && encoded != ascii {
		return fmt.Sprintf(`inline; filename="%s"; filename*=UTF-8''%s`, ascii, encoded)
	}
	return fmt.Sprintf(`inline; filename="%s"`, ascii)
}

func allowedInlineImageMIME(mimeType string) bool {
	switch mimeType {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/x-icon", "image/avif":
		return true
	default:
		return false
	}
}

func validatedFileHomeDir(raw string, roots []proto.FileRootInfo) string {
	if raw == "" || len(raw) > 4096 || !strings.HasPrefix(raw, "/") {
		return ""
	}
	for _, r := range raw {
		if r < 0x20 || r == 0x7f {
			return ""
		}
	}
	for _, seg := range strings.Split(raw, "/") {
		if seg == ".." {
			return ""
		}
	}
	clean := path.Clean(raw)
	if !strings.HasPrefix(clean, "/") || clean == "/" {
		return ""
	}
	for _, root := range roots {
		rp := path.Clean(root.Path)
		if rp == "" || rp == "/" {
			continue
		}
		if clean == rp || strings.HasPrefix(clean, rp+"/") || strings.HasPrefix(rp, clean+"/") {
			return clean
		}
	}
	return ""
}

func (s *Server) getFileRoots(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true}) {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realmName := r.URL.Query().Get("realm")
	realm, ok := s.fileBrowserRealmByName(realmName)
	if !ok {
		writeFileAPIError(w, proto.FileErrorDisabled)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), fileBrowserRPCTimeout)
	defer cancel()
	conn, err := dialContext(ctx, realm.Socket, realm.BrokerUID)
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	defer conn.Close()
	caps, err := helloCaps(conn)
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	req := proto.Control{Type: proto.ControlFileRoots}
	if caps.HasCapability(proto.BrokerCapabilityFileHome) {
		req.Mode = proto.BrokerCapabilityFileHome
	}
	if err := writeControl(conn, req); err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	_ = conn.SetDeadline(time.Now().Add(fileBrowserRPCTimeout))
	frame, err := proto.ReadFrame(conn)
	if err != nil || frame.Type != proto.FrameControl {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	ctrl, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	if ctrl.Type == proto.ControlFileError {
		writeFileAPIError(w, ctrl.Code)
		return
	}
	if ctrl.Type != proto.ControlFileRootsResult {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	roots := ctrl.FileRoots
	if roots == nil {
		roots = []proto.FileRootInfo{}
	}
	resp := map[string]any{
		"realm": realm.Name,
		"roots": roots,
	}
	if homeDir := validatedFileHomeDir(ctrl.HomeDir, roots); homeDir != "" {
		resp["home_dir"] = homeDir
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) getFileStat(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "path": true}) {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realm, ok := s.fileBrowserRealmByName(r.URL.Query().Get("realm"))
	if !ok {
		writeFileAPIError(w, proto.FileErrorDisabled)
		return
	}
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), fileBrowserRPCTimeout)
	defer cancel()
	conn, err := s.dialFileBroker(ctx, realm, proto.Control{Type: proto.ControlFileStat, FilePath: reqPath})
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(fileBrowserRPCTimeout))
	frame, err := proto.ReadFrame(conn)
	if err != nil || frame.Type != proto.FrameControl {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	ctrl, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	if ctrl.Type == proto.ControlFileError {
		writeFileAPIError(w, ctrl.Code)
		return
	}
	if ctrl.Type != proto.ControlFileStatResult || ctrl.FileStat == nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(ctrl.FileStat)
}

func (s *Server) getFileList(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "path": true}) {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realm, ok := s.fileBrowserRealmByName(r.URL.Query().Get("realm"))
	if !ok {
		writeFileAPIError(w, proto.FileErrorDisabled)
		return
	}
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), fileBrowserRPCTimeout)
	defer cancel()
	conn, err := s.dialFileBroker(ctx, realm, proto.Control{Type: proto.ControlFileList, FilePath: reqPath})
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(fileBrowserRPCTimeout))

	var buf bytes.Buffer
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			writeFileAPIError(w, proto.FileErrorIO)
			return
		}
		if frame.Type == proto.FrameData {
			if buf.Len()+len(frame.Payload) > fileBrowserMaxListResponse {
				writeFileAPIError(w, proto.FileErrorTooLarge)
				return
			}
			_, _ = buf.Write(frame.Payload)
			continue
		}
		if frame.Type != proto.FrameControl {
			writeFileAPIError(w, proto.FileErrorIO)
			return
		}
		ctrl, err := proto.DecodeControl(frame.Payload)
		if err != nil {
			writeFileAPIError(w, proto.FileErrorIO)
			return
		}
		if ctrl.Type == proto.ControlFileError {
			writeFileAPIError(w, ctrl.Code)
			return
		}
		if ctrl.Type == proto.ControlFileListDone {
			break
		}
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	// Validate broker JSON before relaying.
	var payload proto.FileListPayload
	if err := json.Unmarshal(buf.Bytes(), &payload); err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

func validSyntaxLangHeader(lang string) bool {
	if lang == "" || len(lang) > 32 {
		return false
	}
	for i := 0; i < len(lang); i++ {
		c := lang[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func (s *Server) getFileDetect(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if !requireSameOriginFetchSite(w, r) {
		return
	}
	if !singleAllowedQuery(r, map[string]bool{"realm": true, "path": true}) {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realm, ok := s.fileBrowserRealmByName(r.URL.Query().Get("realm"))
	if !ok {
		writeFileAPIError(w, proto.FileErrorDisabled)
		return
	}
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), fileBrowserRPCTimeout)
	defer cancel()
	conn, err := s.dialFileBroker(ctx, realm, proto.Control{Type: proto.ControlFileDetect, FilePath: reqPath})
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(fileBrowserRPCTimeout))
	frame, err := proto.ReadFrame(conn)
	if err != nil || frame.Type != proto.FrameControl {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	ctrl, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	if ctrl.Type == proto.ControlFileError {
		writeFileAPIError(w, ctrl.Code)
		return
	}
	if ctrl.Type != proto.ControlFileDetectResult {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	lang := ""
	if validSyntaxLangHeader(ctrl.SyntaxLanguage) {
		lang = ctrl.SyntaxLanguage
	}
	source := ""
	if ctrl.DetectSource == "fast" || ctrl.DetectSource == "magika" {
		source = ctrl.DetectSource
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"syntax_language": lang,
		"source":          source,
	})
}

func (s *Server) getFileRaw(w http.ResponseWriter, r *http.Request) {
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
	if !singleAllowedQuery(r, map[string]bool{
		"realm": true, "path": true, "offset": true, "limit": true, "download": true, "inline_text": true, "inline_pdf": true,
	}) {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realm, ok := s.fileBrowserRealmByName(r.URL.Query().Get("realm"))
	if !ok {
		writeFileAPIError(w, proto.FileErrorDisabled)
		return
	}
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	download := false
	if rawDL := r.URL.Query().Get("download"); rawDL != "" {
		if rawDL != "1" {
			writeFileAPIError(w, proto.FileErrorInvalidPath)
			return
		}
		download = true
	}
	inlineText := false
	if rawIT := r.URL.Query().Get("inline_text"); rawIT != "" {
		if rawIT != "1" {
			writeFileAPIError(w, proto.FileErrorInvalidPath)
			return
		}
		inlineText = true
	}
	inlinePDF := false
	if rawPDF := r.URL.Query().Get("inline_pdf"); rawPDF != "" {
		if rawPDF != "1" {
			writeFileAPIError(w, proto.FileErrorInvalidPath)
			return
		}
		inlinePDF = true
	}
	var offset, limit int64
	if rawOff := r.URL.Query().Get("offset"); rawOff != "" {
		v, err := strconv.ParseInt(rawOff, 10, 64)
		if err != nil || v < 0 {
			writeFileAPIError(w, proto.FileErrorInvalidPath)
			return
		}
		offset = v
	}
	if rawLim := r.URL.Query().Get("limit"); rawLim != "" {
		v, err := strconv.ParseInt(rawLim, 10, 64)
		if err != nil || v <= 0 {
			writeFileAPIError(w, proto.FileErrorInvalidPath)
			return
		}
		limit = v
	}

	timeout := fileBrowserRPCTimeout
	if download || inlinePDF || !inlineText {
		timeout = fileBrowserDownloadTimeout
		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Now().Add(timeout))
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	conn, err := s.dialFileBroker(ctx, realm, proto.Control{
		Type:     proto.ControlFileRead,
		FilePath: reqPath,
		Offset:   offset,
		Limit:    limit,
		Download: download,
	})
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	// First frame must be ControlFileReadMeta or ControlFileError.
	first, err := proto.ReadFrame(conn)
	if err != nil || first.Type != proto.FrameControl {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	meta, err := proto.DecodeControl(first.Payload)
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	if meta.Type == proto.ControlFileError {
		writeFileAPIError(w, meta.Code)
		return
	}
	if meta.Type != proto.ControlFileReadMeta || meta.FileStat == nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}

	w.Header().Set("X-Persea-File-Total-Bytes", strconv.FormatInt(meta.TotalBytes, 10))
	w.Header().Set("X-Persea-File-Truncated", strconv.FormatBool(meta.Truncated))
	w.Header().Set("X-Persea-File-Binary", strconv.FormatBool(meta.IsBinary))
	if validSyntaxLangHeader(meta.SyntaxLanguage) {
		w.Header().Set("X-Persea-File-Syntax-Lang", meta.SyntaxLanguage)
	}
	if meta.DetectAvailable {
		w.Header().Set("X-Persea-File-Detect-Available", "true")
	}

	fullFile := !meta.Truncated && offset == 0 && limit == 0
	if download {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", contentDispositionAttachment(meta.FileStat.Name))
	} else if fullFile && allowedInlineImageMIME(meta.SniffedMIME) {
		w.Header().Set("Content-Type", meta.SniffedMIME)
	} else if fullFile && inlinePDF && meta.SniffedMIME == "application/pdf" {
		// Verified %PDF- magic bytes served strictly same-origin for native PDF viewers.
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'; object-src 'self'")
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", contentDispositionInline(meta.FileStat.Name))
	} else if inlineText && !meta.IsBinary {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	} else {
		// Never serve HTML, SVG, or unknown/truncated binary content inline in this origin.
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", contentDispositionAttachment(meta.FileStat.Name))
	}
	if fullFile && meta.TotalBytes >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(meta.TotalBytes, 10))
	}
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
			if derr == nil && ctrl.Type == proto.ControlFileReadDone {
				completed = true
			}
		}
		break
	}
	// Never return a clean HTTP 200 EOF when the broker stopped mid-transfer.
	if !completed || (fullFile && meta.TotalBytes >= 0 && written != meta.TotalBytes) {
		panic(http.ErrAbortHandler)
	}
}
