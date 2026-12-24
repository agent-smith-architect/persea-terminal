package broker

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"os"
	"path"
	"syscall"
	"time"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

// Reading and editing one staged attachment by its exact name. The staging
// directory is never a file-browser root: it cannot be listed, and nothing in
// it is reachable except a file this broker minted, under the name it minted.

func stagedFinalName(name string) bool {
	return imageFinalName.MatchString(name) || fileFinalName.MatchString(name)
}

// ownsPath reports whether absPath names an attachment in this directory.
func (s *imageStager) ownsPath(absPath string) bool {
	return s != nil && path.Dir(absPath) == s.dir && stagedFinalName(path.Base(absPath))
}

func validStagedFile(info os.FileInfo) bool {
	if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Geteuid()) && stat.Nlink == 1
}

func (s *imageStager) open(name string) (*os.File, os.FileInfo, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.openLocked(name)
}

// openLocked opens a live attachment for reading, or returns a file error
// code. Links are refused rather than followed: any process of the realm user
// can create one here.
func (s *imageStager) openLocked(name string) (*os.File, os.FileInfo, string) {
	if !stagedFinalName(name) {
		return nil, nil, proto.FileErrorOutsideRoots
	}
	directory, err := os.Lstat(s.dir)
	if err != nil {
		return nil, nil, mapFileOpenError(err)
	}
	if validateImageStagingDirectory(directory, uint32(os.Geteuid())) != nil {
		return nil, nil, proto.FileErrorIO
	}
	root, err := os.OpenRoot(s.dir)
	if err != nil {
		return nil, nil, mapFileOpenError(err)
	}
	defer root.Close()
	if opened, err := root.Stat("."); err != nil || !os.SameFile(directory, opened) {
		return nil, nil, proto.FileErrorIO
	}
	named, err := root.Lstat(name)
	if err != nil {
		return nil, nil, mapFileOpenError(err)
	}
	if !validStagedFile(named) {
		return nil, nil, proto.FileErrorNotAFile
	}
	if !s.now().Before(stagedExpiry(named)) {
		return nil, nil, proto.FileErrorNotFound
	}
	file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, nil, mapFileOpenError(err)
	}
	info, err := file.Stat()
	if err != nil || !os.SameFile(named, info) || !validStagedFile(info) {
		_ = file.Close()
		return nil, nil, proto.FileErrorIO
	}
	return file, info, ""
}

func stagedExpiry(info os.FileInfo) time.Time {
	return info.ModTime().Add(stagedTTLForName(info.Name()))
}

// stagedStatInfo reports the file as its own root, so a client can offer
// neither a parent directory nor a listing.
func stagedStatInfo(absPath string, info os.FileInfo, maxPreviewBytes int64) *proto.FileStatInfo {
	name := path.Base(absPath)
	staged := &proto.StagedFileInfo{ExpiresAt: stagedExpiry(info).UTC().Format(time.RFC3339Nano)}
	if fileFinalName.MatchString(name) {
		staged.EditMaxBytes = min(int64(proto.StagedTextMaxBytes), maxPreviewBytes)
	}
	return &proto.FileStatInfo{
		RootLabel: name,
		RootPath:  absPath,
		Path:      absPath,
		RelPath:   ".",
		Name:      name,
		Kind:      "file",
		Size:      info.Size(),
		ModTime:   info.ModTime().UTC().Format(time.RFC3339),
		Staged:    staged,
	}
}

func validStagedText(data []byte) bool {
	return utf8.Valid(data) && bytes.IndexByte(data, 0) < 0
}

// replaceText atomically replaces the text of one staged file, provided its
// content still has the SHA-256 the editor started from. The path, mode and
// expiry stay the same, and the previous text does not survive elsewhere.
func (s *imageStager) replaceText(name, expectedSHA string, data []byte) (proto.Control, string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if !fileFinalName.MatchString(name) {
		return proto.Control{}, proto.FileErrorOutsideRoots
	}
	if len(data) > proto.StagedTextMaxBytes {
		return proto.Control{}, proto.FileErrorTooLarge
	}
	if !validStagedText(data) {
		return proto.Control{}, proto.FileErrorNotText
	}
	file, info, code := s.openLocked(name)
	if code != "" {
		return proto.Control{}, code
	}
	current, err := io.ReadAll(io.LimitReader(file, proto.StagedTextMaxBytes+1))
	_ = file.Close()
	if err != nil {
		return proto.Control{}, proto.FileErrorIO
	}
	if len(current) > proto.StagedTextMaxBytes {
		return proto.Control{}, proto.FileErrorTooLarge
	}
	if !validStagedText(current) {
		return proto.Control{}, proto.FileErrorNotText
	}
	// Text that is already in place succeeds: it is a retry of a save whose
	// answer was lost.
	if !bytes.Equal(current, data) {
		sum := sha256.Sum256(current)
		if hex.EncodeToString(sum[:]) != expectedSHA {
			return proto.Control{}, proto.FileErrorConflict
		}
		if _, err := s.publishFile(func(string) string { return name }, data, info); err != nil {
			if errors.Is(err, errImageCapacity) {
				return proto.Control{}, proto.FileErrorCapacity
			}
			return proto.Control{}, proto.FileErrorIO
		}
	}
	return proto.Control{
		Type: proto.ControlFileStaged, Path: path.Join(s.dir, name), ID: name[len("file-") : len("file-")+32],
		ExpiresAt: stagedExpiry(info).UTC().Format(time.RFC3339Nano),
	}, ""
}

func (s *Server) stagedTextPut(conn net.Conn, writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, msg string) {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: msg})
	}
	if err := conn.SetDeadline(time.Now().Add(s.fileStageDeadline())); err != nil {
		return
	}
	var release func()
	frame, err := proto.ReadFrameWithAdmission(conn, func(t proto.FrameType, n uint32) error {
		if t != proto.FrameFile || int(n) != ctrl.Bytes {
			return errStageFrameMismatch
		}
		rel, ok := s.admitStagePayload(int64(n))
		if !ok {
			return errStageBudgetFull
		}
		release = rel
		return nil
	})
	if release != nil {
		defer release()
	}
	if err != nil {
		if errors.Is(err, errStageBudgetFull) {
			refuse(proto.FileErrorCapacity, "upload memory budget full")
		} else {
			refuse(proto.FileErrorIO, "invalid staged text frame")
		}
		return
	}
	// Editing belongs to the file preview, so it is off wherever that is.
	if s.files == nil || s.files.staging == nil {
		refuse(proto.FileErrorDisabled, "staged text editing disabled")
		return
	}
	absPath, ok := validateRequestedFilePath(ctrl.FilePath)
	if !ok {
		refuse(proto.FileErrorInvalidPath, "invalid path")
		return
	}
	if !s.files.staging.ownsPath(absPath) {
		refuse(proto.FileErrorOutsideRoots, "not a staged attachment")
		return
	}
	staged, code := s.files.staging.replaceText(path.Base(absPath), ctrl.ExpectedSHA, frame.Payload)
	if code != "" {
		refuse(code, "staged text edit refused")
		return
	}
	_ = writer.control(staged)
}
