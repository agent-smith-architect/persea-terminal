package frontdoor

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

// replaceSessionFileText saves an edited text attachment in place. The path is
// confined to the realm's staging subtree here and matched exactly by the
// broker, so no file-browser root is writable through it. If-Match carries the
// SHA-256 of the text the editor started from.
func (s *Server) replaceSessionFileText(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	id, ok := identity(r)
	if !ok || id.uid != s.cfg.Ingress.PeerUID || id.operator != s.cfg.Ingress.OperatorLogin {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query) != 2 || len(query["realm"]) != 1 || len(query["path"]) != 1 {
		writeFileAPIError(w, proto.FileErrorInvalidPath)
		return
	}
	realm, ok := s.fileBrowserRealmByName(query["realm"][0])
	if !ok {
		writeFileAPIError(w, proto.FileErrorDisabled)
		return
	}
	path := query["path"][0]
	fileID, ok := stagedFileID(path, realm, s.cfg.ImageStagingRoot)
	if !ok {
		writeFileAPIError(w, proto.FileErrorOutsideRoots)
		return
	}
	declared, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || len(params) != 0 || declared != "application/octet-stream" {
		writeFileAPIError(w, proto.FileErrorNotText)
		return
	}
	expected, ok := parseETagSHA256(strings.TrimSpace(r.Header.Get("If-Match")))
	if !ok {
		http.Error(w, "If-Match is required", http.StatusPreconditionRequired)
		return
	}

	release, admitted := s.admitUpload(r, proto.StagedTextMaxBytes)
	if !admitted {
		http.Error(w, "too many concurrent uploads", http.StatusTooManyRequests)
		return
	}
	defer release()
	s.extendImageTransferDeadlines(w, true, true)
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, proto.StagedTextMaxBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			w.Header().Set("X-Persea-Max-Upload-Bytes", strconv.Itoa(proto.StagedTextMaxBytes))
			writeFileAPIError(w, proto.FileErrorTooLarge)
		} else {
			http.Error(w, "invalid file body", http.StatusBadRequest)
		}
		return
	}

	result, err := requestRealmFileWrite(r.Context(), realm, proto.Control{
		Type: proto.ControlStagedTextPut, FilePath: path, ExpectedSHA: expected, Bytes: len(body),
	}, body, s.brokerFileStageDuration())
	if err != nil {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}
	if result.Type == proto.ControlFileError {
		writeFileAPIError(w, result.Code)
		return
	}
	if result.Type != proto.ControlFileStaged || result.Path != path || result.ID != fileID || !validStagedFile(result, realm, stagedFileExt(path), s.cfg.ImageStagingRoot) {
		writeFileAPIError(w, proto.FileErrorIO)
		return
	}

	hash := sha256.Sum256([]byte(fileID))
	frontLogf("component=frontdoor event=file_edited realm=%q bytes=%d id_hash=%q", realm.Name, len(body), hex.EncodeToString(hash[:6]))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(stagedImageResponse{
		ID: result.ID, Path: result.Path, Bytes: len(body), MediaType: stagedFileMediaType(body), ExpiresAt: result.ExpiresAt,
	})
}

const stagedFileIDEnd = len("file-") + 32

func stagedFileExt(path string) string { return filepath.Base(path)[stagedFileIDEnd:] }

// stagedFileID returns the ID in a "file-<32 hex><ext>" path inside the
// realm's staging subtree.
func stagedFileID(path string, realm config.Realm, stagingRoot string) (string, bool) {
	base := filepath.Base(path)
	if len(base) < stagedFileIDEnd || !strings.HasPrefix(base, "file-") {
		return "", false
	}
	id := base[len("file-"):stagedFileIDEnd]
	if !stagedImageID.MatchString(id) || !proto.ValidStagedFileExtension(base[stagedFileIDEnd:]) || !validStagedFilePath(path, realm, base, stagingRoot) {
		return "", false
	}
	return id, true
}
