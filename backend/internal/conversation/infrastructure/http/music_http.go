package httpadapter

import (
	"encoding/json"
	"net/http"
	"strings"
)

type musicPlayRequest struct {
	Query     string `json:"query"`
	MusicMode bool   `json:"musicMode"`
	IsBase    bool   `json:"isBase"`
	ByArtist  bool   `json:"byArtist"`
}

type musicToggleBaseRequest struct {
	IsBase bool `json:"isBase"`
}

func (h *Handler) handleMusicLibrary(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tracks":     []any{},
			"activeJobs": []any{},
		})
		return
	}
	tracks, err := h.music.ListTracks(r.Context())
	if err != nil {
		http.Error(w, "music library unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"tracks":     tracks,
		"activeJobs": h.music.ActiveJobs(),
	})
}

func (h *Handler) handleMusicPlay(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	var body musicPlayRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON payload", http.StatusBadRequest)
		return
	}
	res, err := h.music.RequestPlay(r.Context(), body.Query, body.MusicMode, body.IsBase, body.ByArtist)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (h *Handler) handleMusicJob(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	jobID := strings.TrimSpace(r.PathValue("id"))
	if jobID == "" {
		http.Error(w, "missing job id", http.StatusBadRequest)
		return
	}
	job, ok := h.music.GetJob(jobID)
	if !ok {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(job)
}

func (h *Handler) handleMusicStream(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	trackID := strings.TrimSpace(r.PathValue("id"))
	if trackID == "" {
		http.Error(w, "missing track id", http.StatusBadRequest)
		return
	}
	_, audioPath, err := h.music.GetTrackAudioPath(r.Context(), trackID)
	if err != nil {
		http.Error(w, "track not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "audio/mp4")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeFile(w, r, audioPath)
}

func (h *Handler) handleMusicLyrics(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	trackID := strings.TrimSpace(r.PathValue("id"))
	if trackID == "" {
		http.Error(w, "missing track id", http.StatusBadRequest)
		return
	}
	lyrics, ok, err := h.music.GetTrackLyrics(r.Context(), trackID)
	if err != nil {
		http.Error(w, "failed to load lyrics", http.StatusInternalServerError)
		return
	}
	if !ok || lyrics == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if strings.HasPrefix(trackID, "sp_") {
		w.Header().Set("Cache-Control", "public, max-age=86400")
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}
	_ = json.NewEncoder(w).Encode(lyrics)
}

func (h *Handler) handleMusicLyricsStatus(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	trackID := strings.TrimSpace(r.PathValue("id"))
	if trackID == "" {
		http.Error(w, "missing track id", http.StatusBadRequest)
		return
	}
	if st, ok := h.music.GetLyricsSyncState(trackID); ok {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(st)
		return
	}
	if _, hasLrc, _ := h.music.GetTrackLyrics(r.Context(), trackID); hasLrc {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"trackId": trackID,
			"status":  "ready",
			"message": "Letra lista",
		})
		return
	}
	if st, started := h.music.EnsureLyricsForTrack(r.Context(), trackID); started {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(st)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"trackId": trackID,
		"status":  "unavailable",
	})
}

func (h *Handler) handleMusicSetBase(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	trackID := strings.TrimSpace(r.PathValue("id"))
	if trackID == "" {
		http.Error(w, "missing track id", http.StatusBadRequest)
		return
	}
	var body musicToggleBaseRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON payload", http.StatusBadRequest)
		return
	}
	updated, err := h.music.SetBaseTrack(r.Context(), trackID, body.IsBase)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(updated)
}

func (h *Handler) handleMusicDelete(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	trackID := strings.TrimSpace(r.PathValue("id"))
	if trackID == "" {
		http.Error(w, "missing track id", http.StatusBadRequest)
		return
	}
	if err := h.music.DeleteTrack(r.Context(), trackID); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
