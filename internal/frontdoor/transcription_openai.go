package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const maxSpeechResponse = 256 << 10

type openAITranscriber struct {
	client                                   *http.Client
	endpoint, token, model, language, prompt string
}

func (p *openAITranscriber) request(ctx context.Context, clip AudioClip) (*http.Request, error) {
	var framing bytes.Buffer
	writer := multipart.NewWriter(&framing)
	for _, field := range [][2]string{{"response_format", "json"}, {"model", p.model}, {"language", p.language}, {"prompt", p.prompt}} {
		if field[1] != "" {
			if err := writer.WriteField(field[0], field[1]); err != nil {
				return nil, err
			}
		}
	}
	if canonicalAudioType(clip.MediaType) != clip.MediaType || clip.MediaType == "" {
		return nil, errors.New("invalid audio media type")
	}
	name := "dictation." + strings.TrimPrefix(clip.MediaType, "audio/")
	_, err := writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="` + name + `"`},
		"Content-Type":        {clip.MediaType},
	})
	if err != nil {
		return nil, err
	}
	// Leave the file part empty in the framing buffer. Splice the original
	// audio between its headers and the closing delimiter when sending.
	offset := framing.Len()
	if err = writer.Close(); err != nil {
		return nil, err
	}
	body := io.MultiReader(bytes.NewReader(framing.Bytes()[:offset]), bytes.NewReader(clip.Data), bytes.NewReader(framing.Bytes()[offset:]))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint, body)
	if err != nil {
		return nil, err
	}
	req.ContentLength = int64(framing.Len() + len(clip.Data))
	req.Header.Set("Content-Type", writer.FormDataContentType())
	if p.token != "" {
		req.Header.Set("Authorization", "Bearer "+p.token)
	}
	return req, nil
}

func (p *openAITranscriber) Transcribe(ctx context.Context, clip AudioClip) (Transcript, error) {
	invalid := transcriptionFailure{code: "transcription_provider_error"}
	req, err := p.request(ctx, clip)
	if err != nil {
		return Transcript{}, invalid
	}
	res, err := p.client.Do(req)
	if err != nil {
		var timeout net.Error
		if errors.As(err, &timeout) && timeout.Timeout() {
			return Transcript{}, transcriptionFailure{code: "transcription_timeout"}
		}
		if errors.Is(err, errSpeechDestination) {
			return Transcript{}, invalid
		}
		return Transcript{}, transcriptionFailure{code: "transcription_unavailable"}
	}
	defer res.Body.Close()
	invalid.upstreamStatus = res.StatusCode
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return Transcript{}, speechHTTPFailure(res)
	}
	media, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	jsonMedia := media == "application/json" || strings.HasPrefix(media, "application/") && strings.HasSuffix(media, "+json")
	if err != nil || len(res.Header.Values("Content-Type")) != 1 || !jsonMedia {
		return Transcript{}, invalid
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxSpeechResponse+1))
	if err != nil || len(data) > maxSpeechResponse || !utf8.Valid(data) {
		return Transcript{}, invalid
	}
	// Tokenize top-level keys so duplicate text fields cannot overwrite one
	// another and case-insensitive struct matching cannot change their meaning.
	dec := json.NewDecoder(bytes.NewReader(data))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return Transcript{}, invalid
	}
	var text *string
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return Transcript{}, invalid
		}
		if key == "text" {
			if text != nil || dec.Decode(&text) != nil || text == nil || len(*text) > maxTranscript || strings.ContainsRune(*text, utf8.RuneError) {
				return Transcript{}, invalid
			}
		} else if dec.Decode(new(json.RawMessage)) != nil {
			return Transcript{}, invalid
		}
	}
	if tok, err := dec.Token(); err != nil || tok != json.Delim('}') || text == nil || dec.Decode(new(json.RawMessage)) != io.EOF {
		return Transcript{}, invalid
	}
	return Transcript{Text: *text, upstreamStatus: res.StatusCode}, nil
}

func speechHTTPFailure(res *http.Response) transcriptionFailure {
	f := transcriptionFailure{code: "transcription_provider_error", upstreamStatus: res.StatusCode}
	switch res.StatusCode {
	case 400:
		f.code = "invalid_audio"
		var payload struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if json.NewDecoder(io.LimitReader(res.Body, 16<<10)).Decode(&payload) == nil {
			switch payload.Error.Code {
			case "unsupported_parameter", "model_not_found", "invalid_model":
				f.code = "transcription_configuration"
			}
		}
	case 401, 403, 404:
		f.code = "transcription_configuration"
	case 413:
		f.code = "audio_too_large"
	case 415:
		f.code = "unsupported_audio"
	case 422:
		f.code = "invalid_audio"
	case 429:
		f.code = "transcription_busy"
	case 503:
		f.code = "transcription_unavailable"
	case 408, 504:
		f.code = "transcription_timeout"
	}
	if (res.StatusCode == 429 || res.StatusCode == 503) && len(res.Header.Values("Retry-After")) == 1 {
		f.retrySeconds = retrySeconds(res.Header.Get("Retry-After"), time.Now())
	}
	return f
}

func retrySeconds(value string, now time.Time) int {
	if n, err := strconv.ParseUint(value, 10, 64); err == nil {
		return int(max(1, min(n, 60)))
	}
	if at, err := http.ParseTime(value); err == nil && at.After(now) {
		return int((min(at.Sub(now), 60*time.Second) + time.Second - 1) / time.Second)
	}
	return 0
}
