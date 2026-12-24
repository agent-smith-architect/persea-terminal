package frontdoor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	maxImageDimension              = 16384
	defaultImageTransferTimeout    = 120 * time.Second
	defaultBrokerImageStageTimeout = 15 * time.Second
	defaultBrokerFileStageTimeout  = 30 * time.Second
	defaultMaxUploadInFlightBytes  = int64(128 << 20)
	defaultMaxUploadConcurrent     = 4
	stagedPathMaxLen               = 512
)

var stagedPathSegmentsRE = regexp.MustCompile(`^(?:/[A-Za-z0-9][A-Za-z0-9_.-]{0,63})+$`)

// admitUpload reserves both a concurrency slot and an aggregate in-flight byte
// budget before reading a staged image or file body into memory, preventing
// concurrent uploads from exhausting the front-door memory limit.
func (s *Server) admitUpload(r *http.Request, maxBytes int) (func(), bool) {
	reserve := int64(maxBytes)
	if r.ContentLength >= 0 && r.ContentLength < reserve {
		reserve = r.ContentLength
	}
	return s.admitUploadBytes(reserve)
}

func (s *Server) admitUploadBytes(reserve int64) (func(), bool) {
	if reserve < 0 {
		reserve = 0
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	byteLimit := s.maxUploadInFlightBytes
	if byteLimit <= 0 {
		byteLimit = defaultMaxUploadInFlightBytes
	}
	countLimit := s.maxUploadConcurrent
	if countLimit <= 0 {
		countLimit = defaultMaxUploadConcurrent
	}
	if s.uploadInFlightCount >= countLimit || s.uploadInFlightBytes+reserve > byteLimit {
		return nil, false
	}
	s.uploadInFlightCount++
	s.uploadInFlightBytes += reserve
	released := false
	return func() {
		s.uploadMu.Lock()
		defer s.uploadMu.Unlock()
		if released {
			return
		}
		released = true
		s.uploadInFlightCount--
		s.uploadInFlightBytes -= reserve
	}, true
}

func (s *Server) imageTransferDuration() time.Duration {
	if s.imageTransferTimeout > 0 {
		return s.imageTransferTimeout
	}
	return defaultImageTransferTimeout
}

func (s *Server) brokerImageStageDuration() time.Duration {
	if s.brokerImageStageTimeout > 0 {
		return s.brokerImageStageTimeout
	}
	return defaultBrokerImageStageTimeout
}

func (s *Server) brokerFileStageDuration() time.Duration {
	if s.brokerImageStageTimeout > 0 {
		return s.brokerImageStageTimeout
	}
	return defaultBrokerFileStageTimeout
}

func (s *Server) fileUploadMaxBytes() int {
	if s.cfg.FileUploadMaxBytes > 0 {
		return s.cfg.FileUploadMaxBytes
	}
	return s.cfg.ImageUploadMaxBytes
}

// extendImageTransferDeadlines widens per-request read/write deadlines on
// large binary image endpoints without loosening the tight http.Server
// defaults (ReadHeaderTimeout=5s, ReadTimeout/WriteTimeout=15s) that protect
// all ordinary routes.
func (s *Server) extendImageTransferDeadlines(w http.ResponseWriter, read, write bool) {
	rc := http.NewResponseController(w)
	deadline := time.Now().Add(s.imageTransferDuration())
	if read {
		_ = rc.SetReadDeadline(deadline)
	}
	if write {
		_ = rc.SetWriteDeadline(deadline)
	}
}

var allowedImageMediaTypes = map[string]bool{
	"image/gif":  true,
	"image/jpeg": true,
	"image/png":  true,
	"image/webp": true,
}

var stagedImageID = regexp.MustCompile(`^[0-9a-f]{32}$`)

type stagedImageResponse struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	Bytes     int    `json:"bytes"`
	MediaType string `json:"media_type"`
	ExpiresAt string `json:"expires_at"`
}

func (s *Server) stageSessionImage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	id, ok := identity(r)
	if !ok || id.uid != s.cfg.Ingress.PeerUID || id.operator != s.cfg.Ingress.OperatorLogin {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	realm, ok := exactImageRealm(s.cfg.Realms, r.URL.Query())
	if !ok {
		http.Error(w, "invalid realm", http.StatusBadRequest)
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
	if sniffed == "" || sniffed != declared || !validImageDimensions(sniffed, body) {
		http.Error(w, "unsupported image type", http.StatusUnsupportedMediaType)
		return
	}

	result, err := requestRealmImageStageWithTimeout(r.Context(), realm, sniffed, body, s.brokerImageStageDuration())
	if err != nil {
		http.Error(w, "image staging unavailable", http.StatusServiceUnavailable)
		return
	}
	if result.Type == proto.ControlImageRefused {
		http.Error(w, "image staging refused", imageRefusalStatus(result.Code))
		return
	}
	if result.Type != proto.ControlImageStaged || !validStagedImage(result, realm, sniffed, s.cfg.ImageStagingRoot) {
		http.Error(w, "image staging unavailable", http.StatusServiceUnavailable)
		return
	}

	response := stagedImageResponse{ID: result.ID, Path: result.Path, Bytes: len(body), MediaType: sniffed, ExpiresAt: result.ExpiresAt}
	hash := sha256.Sum256([]byte(result.ID))
	frontLogf("component=frontdoor event=image_staged realm=%q bytes=%d media_type=%q id_hash=%q", realm.Name, len(body), sniffed, hex.EncodeToString(hash[:6]))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(response)
}

func exactImageRealm(realms []config.Realm, query map[string][]string) (config.Realm, bool) {
	if len(query) != 1 || len(query["realm"]) != 1 || query["realm"][0] == "" {
		return config.Realm{}, false
	}
	want := query["realm"][0]
	for _, realm := range realms {
		if realm.Name == want {
			return realm, true
		}
	}
	return config.Realm{}, false
}

func imageMediaType(body []byte) string {
	media := http.DetectContentType(body)
	if allowedImageMediaTypes[media] {
		return media
	}
	return ""
}

func validImageDimensions(media string, body []byte) bool {
	if media == "image/webp" {
		// WebP remains sniff-only because these bytes are never decoded or served
		// here. Adding a decoder dependency does not improve this inert handoff.
		return true
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(body))
	return err == nil && cfg.Width >= 1 && cfg.Width <= maxImageDimension && cfg.Height >= 1 && cfg.Height <= maxImageDimension
}

func requestRealmImageStage(ctx context.Context, realm config.Realm, media string, body []byte) (proto.Control, error) {
	return requestRealmImageStageWithTimeout(ctx, realm, media, body, defaultBrokerImageStageTimeout)
}

func requestRealmImageStageWithTimeout(ctx context.Context, realm config.Realm, media string, body []byte, stageTimeout time.Duration) (proto.Control, error) {
	conn, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return proto.Control{}, err
	}
	defer conn.Close()

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	if err := ctx.Err(); err != nil {
		return proto.Control{}, err
	}
	if err := hello(conn); err != nil {
		return proto.Control{}, err
	}
	if stageTimeout <= 0 {
		stageTimeout = defaultBrokerImageStageTimeout
	}
	if err := conn.SetDeadline(time.Now().Add(stageTimeout)); err != nil {
		return proto.Control{}, err
	}
	if err := writeControl(conn, proto.Control{Type: proto.ControlImageStage, MediaType: media, Bytes: len(body)}); err != nil {
		return proto.Control{}, err
	}
	if err := proto.WriteFrame(conn, proto.FrameImage, body); err != nil {
		return proto.Control{}, err
	}
	frame, err := readControlFrame(conn)
	if err != nil {
		return proto.Control{}, err
	}
	if frame.Type != proto.FrameControl {
		return proto.Control{}, fmt.Errorf("invalid image staging response frame")
	}
	result, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		return proto.Control{}, err
	}
	return result, nil
}

func imageRefusalStatus(code string) int {
	switch code {
	case proto.ImageRefusalTooLarge:
		return http.StatusRequestEntityTooLarge
	case proto.ImageRefusalUnsupportedType:
		return http.StatusUnsupportedMediaType
	case proto.ImageRefusalCapacity:
		return http.StatusInsufficientStorage
	case proto.ImageRefusalImagesDisabled, proto.ImageRefusalIO:
		return http.StatusServiceUnavailable
	default:
		return http.StatusServiceUnavailable
	}
}

func validStagedImage(result proto.Control, realm config.Realm, media, stagingRoot string) bool {
	extension := imageExtension(media)
	if !stagedImageID.MatchString(result.ID) || extension == "" {
		return false
	}
	if _, err := time.Parse(time.RFC3339Nano, result.ExpiresAt); err != nil {
		return false
	}
	if stagingRoot == "" {
		// A loaded config always carries the normalized root; the empty value
		// exists only for direct construction and means the default.
		stagingRoot = config.DefaultImageStagingRoot
	}
	root := filepath.Join(stagingRoot, realm.Name)
	clean := filepath.Clean(result.Path)
	basename := "img-" + result.ID + extension
	return filepath.IsAbs(clean) && clean == result.Path &&
		strings.HasPrefix(clean, root+string(filepath.Separator)) && filepath.Base(clean) == basename
}

func imageExtension(media string) string {
	switch media {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	default:
		return ""
	}
}

func (s *Server) stageSessionFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	id, ok := identity(r)
	if !ok || id.uid != s.cfg.Ingress.PeerUID || id.operator != s.cfg.Ingress.OperatorLogin {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		http.Error(w, "invalid query", http.StatusBadRequest)
		return
	}
	realm, ext, ok := exactFileStageQuery(s.cfg.Realms, query)
	if !ok {
		http.Error(w, "invalid realm or file extension", http.StatusBadRequest)
		return
	}
	declared, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || len(params) != 0 || declared != "application/octet-stream" {
		http.Error(w, "unsupported file content type", http.StatusUnsupportedMediaType)
		return
	}

	maxBytes := s.fileUploadMaxBytes()
	if maxBytes <= 0 {
		http.Error(w, "file staging unavailable", http.StatusServiceUnavailable)
		return
	}
	releaseUpload, admitted := s.admitUpload(r, maxBytes)
	if !admitted {
		http.Error(w, "too many concurrent uploads", http.StatusTooManyRequests)
		return
	}
	defer releaseUpload()

	s.extendImageTransferDeadlines(w, true, true)
	limited := http.MaxBytesReader(w, r.Body, int64(maxBytes))
	body, err := io.ReadAll(limited)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			w.Header().Set("X-Persea-Max-Upload-Bytes", strconv.Itoa(maxBytes))
			http.Error(w, "file too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "invalid file body", http.StatusBadRequest)
		}
		return
	}

	mediaType := stagedFileMediaType(body)
	result, err := requestRealmFileStageWithTimeout(r.Context(), realm, ext, body, s.brokerFileStageDuration())
	if err != nil {
		http.Error(w, "file staging unavailable", http.StatusServiceUnavailable)
		return
	}
	if result.Type == proto.ControlFileRefused {
		if result.Code == proto.ImageRefusalTooLarge {
			w.Header().Set("X-Persea-Max-Upload-Bytes", strconv.Itoa(maxBytes))
		}
		http.Error(w, "file staging refused", imageRefusalStatus(result.Code))
		return
	}
	if result.Type != proto.ControlFileStaged || !validStagedFile(result, realm, ext, s.cfg.ImageStagingRoot) {
		http.Error(w, "file staging unavailable", http.StatusServiceUnavailable)
		return
	}

	response := stagedImageResponse{ID: result.ID, Path: result.Path, Bytes: len(body), MediaType: mediaType, ExpiresAt: result.ExpiresAt}
	hash := sha256.Sum256([]byte(result.ID))
	frontLogf("component=frontdoor event=file_staged realm=%q bytes=%d ext=%q media_type=%q id_hash=%q", realm.Name, len(body), ext, mediaType, hex.EncodeToString(hash[:6]))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(response)
}

func stagedFileMediaType(body []byte) string {
	if len(body) > 0 {
		if sniffed, _, err := mime.ParseMediaType(http.DetectContentType(body)); err == nil && sniffed != "" {
			return sniffed
		}
	}
	return "application/octet-stream"
}

func exactFileStageQuery(realms []config.Realm, query map[string][]string) (config.Realm, string, bool) {
	if len(query) < 1 || len(query) > 2 || len(query["realm"]) != 1 || query["realm"][0] == "" {
		return config.Realm{}, "", false
	}
	ext := ""
	for key, values := range query {
		switch key {
		case "realm":
		case "ext":
			if len(values) != 1 || !proto.ValidStagedFileExtension(values[0]) {
				return config.Realm{}, "", false
			}
			ext = values[0]
		default:
			return config.Realm{}, "", false
		}
	}
	want := query["realm"][0]
	for _, realm := range realms {
		if realm.Name == want {
			return realm, ext, true
		}
	}
	return config.Realm{}, "", false
}

func requestRealmFileStageWithTimeout(ctx context.Context, realm config.Realm, ext string, body []byte, stageTimeout time.Duration) (proto.Control, error) {
	return requestRealmFileWrite(ctx, realm, proto.Control{Type: proto.ControlFileStage, FileExt: ext, Bytes: len(body)}, body, stageTimeout)
}

// requestRealmFileWrite sends one request followed by its file payload and
// returns the broker's single reply.
func requestRealmFileWrite(ctx context.Context, realm config.Realm, request proto.Control, body []byte, stageTimeout time.Duration) (proto.Control, error) {
	conn, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return proto.Control{}, err
	}
	defer conn.Close()

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	if err := ctx.Err(); err != nil {
		return proto.Control{}, err
	}
	if err := hello(conn); err != nil {
		return proto.Control{}, err
	}
	if stageTimeout <= 0 {
		stageTimeout = defaultBrokerFileStageTimeout
	}
	if err := conn.SetDeadline(time.Now().Add(stageTimeout)); err != nil {
		return proto.Control{}, err
	}
	if err := writeControl(conn, request); err != nil {
		return proto.Control{}, err
	}
	if err := proto.WriteFrame(conn, proto.FrameFile, body); err != nil {
		return proto.Control{}, err
	}
	frame, err := readControlFrame(conn)
	if err != nil {
		return proto.Control{}, err
	}
	if frame.Type != proto.FrameControl {
		return proto.Control{}, fmt.Errorf("invalid file staging response frame")
	}
	result, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		return proto.Control{}, err
	}
	return result, nil
}

func validStagedFile(result proto.Control, realm config.Realm, ext, stagingRoot string) bool {
	if !stagedImageID.MatchString(result.ID) || !proto.ValidStagedFileExtension(ext) {
		return false
	}
	if _, err := time.Parse(time.RFC3339Nano, result.ExpiresAt); err != nil {
		return false
	}
	return validStagedFilePath(result.Path, realm, "file-"+result.ID+ext, stagingRoot)
}

// validStagedFilePath confines path to the realm's staging subtree, under the
// exact basename.
func validStagedFilePath(path string, realm config.Realm, basename, stagingRoot string) bool {
	if stagingRoot == "" {
		stagingRoot = config.DefaultImageStagingRoot
	}
	root := filepath.Join(stagingRoot, realm.Name)
	clean := filepath.Clean(path)
	return len(clean) <= stagedPathMaxLen && filepath.IsAbs(clean) && clean == path &&
		stagedPathSegmentsRE.MatchString(clean) &&
		strings.HasPrefix(clean, root+string(filepath.Separator)) && filepath.Base(clean) == basename
}
