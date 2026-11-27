package httpadapter

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

const maxCoverCacheEntries = 64

type cachedCover struct {
	data        []byte
	contentType string
}

type coverFlight struct {
	done   chan struct{}
	result cachedCover
	ok     bool
}

var (
	coverCacheMu    sync.RWMutex
	coverCacheMap   = make(map[string]cachedCover)
	coverCacheOrder []string

	coverFlightMu sync.Mutex
	coverFlights  = make(map[string]*coverFlight)
)

func (h *Handler) handleMusicCover(w http.ResponseWriter, r *http.Request) {
	if h.music == nil {
		http.Error(w, "music module unavailable", http.StatusServiceUnavailable)
		return
	}
	trackID := strings.TrimSpace(r.PathValue("id"))
	if trackID == "" {
		http.Error(w, "missing track id", http.StatusBadRequest)
		return
	}

	if cached, ok := readCoverCache(trackID); ok {
		if len(cached.data) == 0 {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", cached.contentType)
		w.Header().Set("Cache-Control", "public, max-age=86400")
		_, _ = w.Write(cached.data)
		return
	}

	_, audioPath, err := h.music.GetTrackAudioPath(r.Context(), trackID)
	if err != nil {
		http.Error(w, "track not found", http.StatusNotFound)
		return
	}

	// Singleflight deduplication per trackID: concurrent requests share one extraction
	// and never negatively cache a cancelled request.
	coverFlightMu.Lock()
	if fl, inFlight := coverFlights[trackID]; inFlight {
		coverFlightMu.Unlock()
		select {
		case <-fl.done:
			if len(fl.result.data) == 0 {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			w.Header().Set("Content-Type", fl.result.contentType)
			w.Header().Set("Cache-Control", "public, max-age=86400")
			_, _ = w.Write(fl.result.data)
			return
		case <-r.Context().Done():
			return
		}
	}
	fl := &coverFlight{done: make(chan struct{})}
	coverFlights[trackID] = fl
	coverFlightMu.Unlock()

	// Detach extraction timeout from a single caller's cancellation so one aborted browser
	// request cannot poison other waiters or negatively cache a valid cover.
	extractCtx, extractCancel := context.WithTimeout(context.Background(), 4*time.Second)
	imgBytes, contentType, completed := extractEmbeddedCover(extractCtx, audioPath)
	extractCancel()

	fl.result = cachedCover{data: imgBytes, contentType: contentType}
	fl.ok = completed
	if completed {
		writeCoverCache(trackID, fl.result)
	}

	coverFlightMu.Lock()
	delete(coverFlights, trackID)
	coverFlightMu.Unlock()
	close(fl.done)

	if r.Context().Err() != nil {
		return
	}
	if len(imgBytes) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	_, _ = w.Write(imgBytes)
}

func readCoverCache(trackID string) (cachedCover, bool) {
	coverCacheMu.RLock()
	defer coverCacheMu.RUnlock()
	v, ok := coverCacheMap[trackID]
	return v, ok
}

func writeCoverCache(trackID string, entry cachedCover) {
	coverCacheMu.Lock()
	defer coverCacheMu.Unlock()
	if _, exists := coverCacheMap[trackID]; !exists {
		coverCacheOrder = append(coverCacheOrder, trackID)
	}
	coverCacheMap[trackID] = entry
	for len(coverCacheOrder) > maxCoverCacheEntries {
		oldest := coverCacheOrder[0]
		coverCacheOrder = coverCacheOrder[1:]
		delete(coverCacheMap, oldest)
	}
}

// extractEmbeddedCover extracts embedded JPEG/PNG artwork directly from M4A/MP4 `covr` atoms
// in < 1 ms (zero subprocesses), falling back to ffmpeg for other containers (MP3/FLAC/OGG).
// Returns (bytes, contentType, completed) where completed=false indicates timeout/cancellation
// so callers never negatively cache transient failures.
func extractEmbeddedCover(ctx context.Context, audioPath string) ([]byte, string, bool) {
	if data, ct, ok := extractMP4CovrAtom(audioPath); ok {
		return data, ct, true
	}
	return extractCoverViaFFmpeg(ctx, audioPath)
}

func detectImageContentType(data []byte) (string, bool) {
	if len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
		return "image/jpeg", true
	}
	if len(data) >= 8 &&
		data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47 &&
		data[4] == 0x0D && data[5] == 0x0A && data[6] == 0x1A && data[7] == 0x0A {
		return "image/png", true
	}
	if len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP" {
		return "image/webp", true
	}
	return "", false
}

// extractMP4CovrAtom walks the ISO-BMFF container tree (moov -> udta -> meta -> ilst -> covr -> data)
// without loading the audio media data (`mdat`) into memory.
func extractMP4CovrAtom(path string) ([]byte, string, bool) {
	f, err := os.Open(path)
	if err != nil {
		return nil, "", false
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || info.Size() < 16 {
		return nil, "", false
	}
	return walkMP4Boxes(f, 0, info.Size(), 0)
}

func walkMP4Boxes(r io.ReadSeeker, start, end int64, depth int) ([]byte, string, bool) {
	if depth > 8 || start >= end {
		return nil, "", false
	}
	var hdr [8]byte
	pos := start
	for pos+8 <= end {
		if _, err := r.Seek(pos, io.SeekStart); err != nil {
			return nil, "", false
		}
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			return nil, "", false
		}
		size := int64(binary.BigEndian.Uint32(hdr[0:4]))
		boxType := string(hdr[4:8])
		headerSize := int64(8)

		if size == 1 {
			var ext [8]byte
			if _, err := io.ReadFull(r, ext[:]); err != nil {
				return nil, "", false
			}
			size = int64(binary.BigEndian.Uint64(ext[:]))
			headerSize = 16
		} else if size == 0 {
			size = end - pos
		}
		if size < headerSize || pos+size > end {
			return nil, "", false
		}

		payloadStart := pos + headerSize
		boxEnd := pos + size

		switch boxType {
		case "moov", "udta", "ilst", "covr":
			if img, ct, ok := walkMP4Boxes(r, payloadStart, boxEnd, depth+1); ok {
				return img, ct, true
			}
		case "meta":
			// FullBox: 4-byte version/flags precedes child atoms
			if img, ct, ok := walkMP4Boxes(r, payloadStart+4, boxEnd, depth+1); ok {
				return img, ct, true
			}
		case "data":
			// iTunes `data` atom inside `covr`: 8 bytes (type indicator + locale) followed by raw image bytes
			imgStart := payloadStart + 8
			imgLen := boxEnd - imgStart
			if imgLen > 32 && imgLen <= 4<<20 {
				if _, err := r.Seek(imgStart, io.SeekStart); err == nil {
					buf := make([]byte, imgLen)
					if _, err := io.ReadFull(r, buf); err == nil {
						if ct, ok := detectImageContentType(buf); ok {
							return buf, ct, true
						}
					}
				}
			}
		}
		pos = boxEnd
	}
	return nil, "", false
}

func extractCoverViaFFmpeg(ctx context.Context, audioPath string) ([]byte, string, bool) {
	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	cmd := exec.CommandContext(
		reqCtx,
		"ffmpeg",
		"-hide_banner",
		"-loglevel", "error",
		"-i", audioPath,
		"-an",
		"-vcodec", "mjpeg",
		"-frames:v", "1",
		"-f", "image2pipe",
		"pipe:1",
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 2 * time.Second

	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		// Do not negatively cache if ffmpeg timed out or was cancelled.
		if reqCtx.Err() != nil {
			return nil, "", false
		}
		return nil, "", true
	}
	data := out.Bytes()
	if ct, ok := detectImageContentType(data); ok {
		return data, ct, true
	}
	return nil, "", true
}
