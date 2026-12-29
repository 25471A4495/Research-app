import { useEffect, useRef, useState } from 'react';
import { Bookmark, Copy, Loader2, Mic, Square, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import {
  deleteSavedResearchItem,
  listSavedResearchItems,
  saveResearchItemToFirestore,
  type SavedResearchItemRecord,
} from '../lib/firestore.ts';

interface TranscribeResult {
  transcript: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  modelUsed: string;
}

export function AudioTranscriptionPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [recording, setRecording] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prompt, setPrompt] = useState(
    'Transcribe accurately with speaker labels if multiple speakers appear and keep technical terminology intact.'
  );
  const [result, setResult] = useState<TranscribeResult | null>(null);
  const [savedItems, setSavedItems] = useState<SavedResearchItemRecord[]>([]);

  const refreshSaved = async () => {
    try {
      setSavedItems(await listSavedResearchItems('audio_transcript'));
    } catch {
      // ignore if not signed in
    }
  };

  useEffect(() => {
    void refreshSaved();
    return () => {
      recorderRef.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const uploadAudioBlob = async (blob: Blob, filename: string) => {
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append('audio', blob, filename);
      formData.append('prompt', prompt);
      const { data } = await apiClient.post<TranscribeResult>('/studio/transcribe-audio', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setResult(data);
      toast.success('Audio transcribed successfully.');
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        (err instanceof Error ? err.message : 'Transcription failed.');
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void uploadAudioBlob(file, file.name);
    e.target.value = '';
  };

  const toggleRecording = async () => {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const mime = recorder.mimeType || 'audio/webm';
        const ext = mime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size > 0) {
          void uploadAudioBlob(blob, `voice-note-${Date.now()}.${ext}`);
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Microphone access denied.');
    }
  };

  const handleSave = async () => {
    if (!result) return;
    setSaving(true);
    try {
      await saveResearchItemToFirestore({
        kind: 'audio_transcript',
        title: result.filename || 'Audio Transcript',
        summary: result.transcript.slice(0, 400),
        content: result.transcript,
        tags: ['transcript', result.modelUsed],
      });
      toast.success('Transcript saved to Firestore.');
      await refreshSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save transcript.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result.transcript);
    toast.success('Transcript copied.');
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteSavedResearchItem(id);
      setSavedItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete transcript.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-fg tracking-tight">
          Audio Transcription
        </h1>
        <p className="text-sm text-fg-secondary mt-1">
          Record lectures, voice notes, or upload audio files powered by Gemini 3.5 Transcribe.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-fg-secondary">Transcription Instructions</span>
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                maxLength={600}
                className="w-full px-3 py-2 rounded-lg border border-border bg-bg text-sm text-fg focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={loading}
                onClick={toggleRecording}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium cursor-pointer disabled:opacity-50 ${
                  recording
                    ? 'bg-error text-white'
                    : 'bg-primary hover:bg-primary-hover text-on-primary'
                }`}
              >
                {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>{recording ? 'Stop & Transcribe' : 'Record Microphone'}</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,.mp3,.wav,.webm,.m4a,.ogg,.flac"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={loading || recording}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-border bg-surface-elevated hover:bg-surface-hover text-sm font-medium text-fg cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>Upload Audio File</span>
              </button>

              {loading && (
                <div className="inline-flex items-center gap-2 text-xs text-fg-secondary">
                  <Loader2 className="w-4 h-4 animate-spin text-primary" />
                  <span>Transcribing audio…</span>
                </div>
              )}
            </div>
            <p className="text-[11px] text-fg-muted">
              Supported formats: MP3, WAV, WebM, M4A, OGG, FLAC (max 20 MB).
            </p>
          </div>

          {result ? (
            <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
                <div>
                  <div className="text-sm font-semibold text-fg">{result.filename}</div>
                  <div className="text-[11px] text-fg-muted">
                    {result.mimeType} · {(result.sizeBytes / 1024).toFixed(1)} KB · {result.modelUsed}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-elevated hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSave}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-xs font-medium text-on-primary cursor-pointer disabled:opacity-50"
                  >
                    <Bookmark className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving…' : 'Save Transcript'}</span>
                  </button>
                </div>
              </div>
              <div className="whitespace-pre-wrap text-sm leading-relaxed text-fg bg-bg rounded-lg border border-border p-4 max-h-[420px] overflow-y-auto">
                {result.transcript}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-surface/50 p-10 text-center text-sm text-fg-muted">
              Record a voice note or upload an audio file to see the full transcript here.
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 space-y-3 h-fit">
          <div className="text-xs font-semibold text-fg">Saved Transcripts</div>
          {savedItems.length === 0 ? (
            <p className="text-xs text-fg-muted">
              Transcripts you save sync securely per account in Firestore.
            </p>
          ) : (
            <div className="space-y-2">
              {savedItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-border bg-bg p-3 flex items-start justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setResult({
                        filename: item.title,
                        transcript: item.content,
                        mimeType: 'saved',
                        sizeBytes: item.content.length,
                        modelUsed: 'firestore',
                      })
                    }
                    className="text-left min-w-0 flex-1 cursor-pointer"
                  >
                    <div className="text-xs font-medium text-fg truncate">{item.title}</div>
                    <div className="text-[11px] text-fg-muted line-clamp-2 mt-0.5">
                      {item.summary}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    aria-label="Delete transcript"
                    className="text-fg-muted hover:text-error p-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
