package frontdoor

import (
	"encoding/json"
	"net/http"
)

// GET /api/capabilities returns optional read-only front-door integration
// capabilities configured by the host manifest (such as an external file
// preview endpoint). Requires the same ingress operator identity as other
// authenticated reads, sets Cache-Control: no-store, and omits unconfigured
// capabilities so default deployments stay silent.

type capabilitiesResponse struct {
	SpeechToText      *speechCapability `json:"speech_to_text,omitempty"`
	FilePreviewURL    string            `json:"file_preview_url,omitempty"`
	FileBrowserRealms []string          `json:"file_browser_realms,omitempty"`
	ReviewRealms      []string          `json:"review_realms,omitempty"`
	UsageGauge        bool              `json:"usage_gauge,omitempty"`
}

func (s *Server) getCapabilities(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid capabilities request", http.StatusBadRequest)
		return
	}
	fbRealms := s.fileBrowserRealms()
	revRealms := s.reviewRealms()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(capabilitiesResponse{
		SpeechToText:      s.speechCapability(),
		FilePreviewURL:    s.cfg.FilePreviewURL,
		FileBrowserRealms: fbRealms,
		ReviewRealms:      revRealms,
		UsageGauge:        s.cfg.UsageGaugeDir != "",
	})
}
