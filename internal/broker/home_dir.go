package broker

import (
	"os"
	"os/user"
	"path/filepath"
	"strconv"
)

func homeDirForUID(uid uint32) string {
	if uint32(os.Geteuid()) == uid {
		if h, err := os.UserHomeDir(); err == nil && filepath.IsAbs(h) {
			return filepath.Clean(h)
		}
	}
	if u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10)); err == nil && filepath.IsAbs(u.HomeDir) {
		return filepath.Clean(u.HomeDir)
	}
	return ""
}
