// Audio in: the default microphone (cpal: WASAPI on Windows, ALSA on Linux, which PipeWire and PulseAudio
// both answer) or a WAV file played in real time (dev tests), both mixed down to mono 16 kHz for Parakeet and
// metered for the listening animation.

use crate::{Ev, RATE};
#[cfg(any(windows, target_os = "linux"))]
use crate::log;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex};

/// Mono, any rate in, 16 kHz out. Each output sample averages the input it covers (a box filter),
/// which is enough anti-aliasing for speech.
pub struct Resampler {
    step: f64,
    next: f64,
    base: usize,
    hist: Vec<f32>,
}

impl Resampler {
    pub fn new(rate: u32) -> Self {
        Resampler { step: rate as f64 / RATE as f64, next: 0.0, base: 0, hist: Vec::new() }
    }

    pub fn push(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.step == 1.0 {
            return out.extend_from_slice(input);
        }
        self.hist.extend_from_slice(input);
        let half = (self.step / 2.0).max(0.5);
        loop {
            let lo = (self.next - half).floor().max(0.0) as usize;
            let hi = (self.next + half).ceil() as usize;
            if hi > self.base + self.hist.len() {
                break;
            }
            let s = &self.hist[lo - self.base..hi - self.base];
            out.push(s.iter().sum::<f32>() / s.len() as f32);
            self.next += self.step;
        }
        let keep = ((self.next - half).floor().max(0.0) as usize).max(self.base);
        self.hist.drain(..keep - self.base);
        self.base = keep;
    }
}

/// Where captured audio goes: the take buffer (16 kHz mono) and level events.
pub struct Sink {
    buf: Arc<Mutex<Vec<f32>>>,
    tx: Sender<Ev>,
    resampler: Option<Resampler>,
    channels: usize,
    mono: Vec<f32>,
    out: Vec<f32>,
}

impl Sink {
    pub fn new(buf: Arc<Mutex<Vec<f32>>>, tx: Sender<Ev>) -> Self {
        Sink { buf, tx, resampler: None, channels: 1, mono: Vec::new(), out: Vec::new() }
    }

    fn start(&mut self, rate: u32, channels: usize) {
        self.resampler = Some(Resampler::new(rate));
        self.channels = channels.max(1);
    }

    /// Interleaved samples at the rate and channel count given to start().
    pub fn feed(&mut self, data: &[f32]) {
        let ch = self.channels;
        self.mono.clear();
        self.mono.extend(data.chunks(ch).map(|f| f.iter().sum::<f32>() / f.len() as f32));
        if self.mono.is_empty() {
            return;
        }
        let rms = (self.mono.iter().map(|s| s * s).sum::<f32>() / self.mono.len() as f32).sqrt();
        // Same scale as the Mac helper: about -55 dB is silence, -15 dB is loud speech.
        let level = ((20.0 * rms.max(1e-7).log10() as f64 + 55.0) / 40.0).clamp(0.0, 1.0);
        self.out.clear();
        if let Some(r) = self.resampler.as_mut() {
            r.push(&self.mono, &mut self.out);
        }
        self.buf.lock().unwrap().extend_from_slice(&self.out);
        let _ = self.tx.send(Ev::Level(level));
    }
}

// ---------- Gemini Live PCM streaming (20 ms mono 16 kHz PCM16 LE, base64 over stdio IPC) ----------

/// 20 ms frame at 16 kHz mono (320 samples = 640 bytes of signed PCM16 LE).
pub const LIVE_FRAME_SAMPLES: usize = (RATE / 50) as usize;
pub const LIVE_FRAME_BYTES: usize = LIVE_FRAME_SAMPLES * 2;
/// Bounded callback-to-emitter queue: 50 frames = 1 s (32 KB max in flight).
const LIVE_QUEUE_FRAMES: usize = 50;

/// Converts normalized f32 samples ([-1.0, 1.0]) to signed PCM16 little-endian bytes.
/// Non-finite samples (NaN/inf) become silence (0); out-of-range values are clamped.
pub fn f32_to_pcm16_le(samples: &[f32], out: &mut Vec<u8>) {
    out.reserve(samples.len() * 2);
    for &raw in samples {
        let s = if raw.is_finite() { raw.clamp(-1.0, 1.0) } else { 0.0 };
        let v = if s < 0.0 {
            (s * 32768.0).round() as i32
        } else {
            (s * 32767.0).round() as i32
        }
        .clamp(-32768, 32767) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
}

/// RFC 4648 standard Base64 encoder (no external crate dependency).
pub fn base64_encode(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= bytes.len() {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | (bytes[i + 2] as u32);
        out.push(T[((n >> 18) & 0x3F) as usize] as char);
        out.push(T[((n >> 12) & 0x3F) as usize] as char);
        out.push(T[((n >> 6) & 0x3F) as usize] as char);
        out.push(T[(n & 0x3F) as usize] as char);
        i += 3;
    }
    match bytes.len() - i {
        1 => {
            let n = (bytes[i] as u32) << 16;
            out.push(T[((n >> 18) & 0x3F) as usize] as char);
            out.push(T[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8);
            out.push(T[((n >> 18) & 0x3F) as usize] as char);
            out.push(T[((n >> 12) & 0x3F) as usize] as char);
            out.push(T[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

/// JSON-line IPC frame matching macOS livemic.swift and src-tauri/src/voice.rs (`live_line`).
pub fn pcm_message(pcm: &[u8]) -> serde_json::Value {
    serde_json::json!({ "type": "pcm", "data": base64_encode(pcm) })
}

/// Non-blocking streaming sink for Live mode: mixes to mono, resamples to 16 kHz, frames 20 ms
/// (320-sample / 640-byte) PCM16 LE chunks, and pushes them to a bounded channel without locking
/// stdout or performing JSON serialization inside the real-time audio callback.
pub struct LiveSink {
    frame_tx: SyncSender<Vec<u8>>,
    resampler: Option<Resampler>,
    channels: usize,
    mono: Vec<f32>,
    resampled: Vec<f32>,
    pending: Vec<f32>,
}

impl LiveSink {
    pub fn new(frame_tx: SyncSender<Vec<u8>>) -> Self {
        LiveSink {
            frame_tx,
            resampler: None,
            channels: 1,
            mono: Vec::new(),
            resampled: Vec::new(),
            pending: Vec::with_capacity(LIVE_FRAME_SAMPLES * 2),
        }
    }

    pub fn start(&mut self, rate: u32, channels: usize) {
        self.resampler = Some(Resampler::new(rate));
        self.channels = channels.max(1);
        self.pending.clear();
    }

    /// Number of incomplete 16 kHz samples carried over for the next callback.
    #[cfg(test)]
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }

    /// Feeds interleaved samples at the rate and channel count given to `start()`.
    /// Complete 20 ms frames are queued via `try_send` (never blocks; drops on overflow).
    /// Returns the number of frames queued.
    pub fn feed(&mut self, data: &[f32]) -> usize {
        let ch = self.channels;
        self.mono.clear();
        self.mono.extend(data.chunks(ch).map(|f| f.iter().sum::<f32>() / f.len() as f32));
        if self.mono.is_empty() {
            return 0;
        }
        self.resampled.clear();
        if let Some(r) = self.resampler.as_mut() {
            r.push(&self.mono, &mut self.resampled);
        }
        self.pending.extend_from_slice(&self.resampled);
        let mut sent = 0;
        while self.pending.len() >= LIVE_FRAME_SAMPLES {
            let mut frame = Vec::with_capacity(LIVE_FRAME_BYTES);
            f32_to_pcm16_le(&self.pending[..LIVE_FRAME_SAMPLES], &mut frame);
            self.pending.drain(..LIVE_FRAME_SAMPLES);
            if self.frame_tx.try_send(frame).is_ok() {
                sent += 1;
            }
        }
        sent
    }
}

/// Drains PCM16 frames off the audio callback thread and emits JSON IPC lines.
/// Exits automatically when the matching `SyncSender` is dropped (stream shutdown).
fn spawn_pcm_emitter(rx: Receiver<Vec<u8>>) {
    std::thread::spawn(move || {
        while let Ok(frame) = rx.recv() {
            crate::emit(pcm_message(&frame));
        }
    });
}

/// Why the microphone didn't open or stopped: "missing", "busy", "blocked", "lost" or "failed", with the
/// system's own words. The app turns the reason into what Jarvis says.
#[derive(Debug, Clone, PartialEq)]
pub struct MicError {
    pub reason: &'static str,
    pub detail: String,
}

impl MicError {
    pub fn new(reason: &'static str, detail: impl Into<String>) -> Self {
        MicError { reason, detail: detail.into() }
    }
}

// E_ACCESSDENIED, which cpal passes on as an unclassified backend error: what a Windows desktop app gets when a
// privacy switch, a policy or security software keeps it off the microphone.
#[cfg(any(windows, target_os = "linux"))]
const ACCESS_DENIED: &str = "(os error -2147024891)";

/// A cpal error as a MicError, or None for a glitch the stream carries on through (a dropped buffer, a refused
/// priority boost, a rerouted default), which must not end the take. `opening`: while starting, not mid-take.
#[cfg(any(windows, target_os = "linux"))]
pub fn mic_problem(e: &cpal::Error, opening: bool) -> Option<MicError> {
    use cpal::ErrorKind::*;
    let detail = e.to_string();
    let reason = match e.kind() {
        Xrun | RealtimeDenied | DeviceChanged => return None,
        PermissionDenied => "blocked",
        _ if detail.contains(ACCESS_DENIED) => "blocked",
        DeviceBusy => "busy",
        DeviceNotAvailable if opening => "missing",
        DeviceNotAvailable | StreamInvalidated => "lost",
        _ => "failed",
    };
    Some(MicError { reason, detail })
}

#[cfg(any(windows, target_os = "linux"))]
fn open_failed(e: cpal::Error) -> MicError {
    mic_problem(&e, true).unwrap_or_else(|| MicError::new("failed", e.to_string()))
}

/// Recording stops when this is dropped.
pub struct Source {
    #[cfg(any(windows, target_os = "linux"))]
    _stream: Option<cpal::Stream>,
    stop: Arc<AtomicBool>,
}

impl Drop for Source {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

pub fn read_wav(path: &Path) -> Result<(Vec<f32>, u32), String> {
    let mut r = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let spec = r.spec();
    let raw: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => r.samples::<f32>().map(|s| s.unwrap_or(0.0)).collect(),
        hound::SampleFormat::Int => {
            let scale = (1i64 << (spec.bits_per_sample - 1)) as f32;
            r.samples::<i32>().map(|s| s.unwrap_or(0) as f32 / scale).collect()
        }
    };
    let ch = spec.channels.max(1) as usize;
    let mono: Vec<f32> = raw.chunks(ch).map(|f| f.iter().sum::<f32>() / f.len() as f32).collect();
    let mut out = Vec::new();
    Resampler::new(spec.sample_rate).push(&mono, &mut out);
    Ok((out, RATE))
}

/// Dev stand-in for the mic: plays a WAV into the sink at real speed, then silence until stopped.
pub fn play_file(path: &Path, mut sink: Sink) -> Result<Source, String> {
    let (samples, _) = read_wav(path)?;
    sink.start(RATE, 1);
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    std::thread::spawn(move || {
        let chunk = RATE as usize / 50;
        let silence = vec![0.0f32; chunk];
        let mut i = 0;
        while !stop2.load(Ordering::Relaxed) {
            let piece = if i < samples.len() { &samples[i..(i + chunk).min(samples.len())] } else { &silence[..] };
            sink.feed(piece);
            i += chunk;
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    });
    Ok(Source {
        #[cfg(any(windows, target_os = "linux"))]
        _stream: None,
        stop,
    })
}

#[cfg(any(windows, target_os = "linux"))]
pub fn has_input() -> bool {
    use cpal::traits::HostTrait;
    cpal::default_host().default_input_device().is_some()
}

/// The mic picked in the panel, by name (cpal has no id that survives a replug); None is the default.
pub static CHOSEN: Mutex<Option<String>> = Mutex::new(None);

/// Names once each, in the order listed: the picker can't tell two mics with one name apart anyway.
#[cfg(any(windows, target_os = "linux", test))]
pub fn unique(names: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    names.into_iter().filter(|n| !n.is_empty() && seen.insert(n.clone())).collect()
}

#[cfg(any(windows, target_os = "linux"))]
fn name_of(d: &cpal::Device) -> Option<String> {
    use cpal::traits::DeviceTrait;
    d.description().ok().map(|x| x.name().to_owned())
}

/// {"type":"mics"}: every input by name, the default's, and the pick (the panel's mic picker).
#[cfg(any(windows, target_os = "linux"))]
pub fn mics() -> serde_json::Value {
    use cpal::traits::HostTrait;
    let host = cpal::default_host();
    let names = unique(host.input_devices().map(|l| l.filter_map(|d| name_of(&d)).collect::<Vec<_>>()).unwrap_or_default());
    let list: Vec<_> = names.iter().map(|n| serde_json::json!({ "id": n, "name": n })).collect();
    let default = host.default_input_device().and_then(|d| name_of(&d)).unwrap_or_default();
    serde_json::json!({ "type": "mics", "list": list, "default": default, "chosen": CHOSEN.lock().unwrap().clone().unwrap_or_default() })
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn mics() -> serde_json::Value {
    serde_json::json!({ "type": "mics", "list": [], "default": "", "chosen": "" })
}

/// Every microphone the system lists, the default one, and the format each records in, or why it can't (--devices,
/// for diagnostics reports).
#[cfg(any(windows, target_os = "linux"))]
pub fn devices() -> serde_json::Value {
    use cpal::traits::{DeviceTrait, HostTrait};
    use serde_json::json;
    let host = cpal::default_host();
    let about = |d: &cpal::Device| {
        let name = d.description().map(|x| x.name().to_owned()).unwrap_or_else(|e| format!("(no name: {e})"));
        match d.default_input_config() {
            Ok(c) => json!({ "name": name, "format": format!("{:?} {} Hz {} ch", c.sample_format(), c.sample_rate(), c.channels()) }),
            Err(e) => {
                let p = open_failed(e);
                json!({ "name": name, "error": p.detail, "reason": p.reason })
            }
        }
    };
    let inputs = match host.input_devices() {
        Ok(list) => json!(list.map(|d| about(&d)).collect::<Vec<_>>()),
        Err(e) => json!({ "error": e.to_string() }),
    };
    json!({ "type": "devices", "host": host.id().name(), "default": host.default_input_device().map(|d| about(&d)), "inputs": inputs })
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn devices() -> serde_json::Value {
    serde_json::json!({ "type": "devices", "unsupported": true })
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn has_input() -> bool {
    false
}

#[cfg(any(windows, target_os = "linux"))]
fn pick_input_device() -> Result<cpal::Device, MicError> {
    use cpal::traits::HostTrait;
    // The picked mic while it's plugged in, else the default.
    let host = cpal::default_host();
    let chosen = CHOSEN.lock().unwrap().clone();
    let picked = chosen.and_then(|want| host.input_devices().ok()?.find(|d| name_of(d).as_deref() == Some(want.as_str())));
    picked.or_else(|| host.default_input_device()).ok_or_else(|| MicError::new("missing", "no default input device"))
}

/// Opens a mic on a thread of its own that holds the stream until the Source is dropped: WASAPI needs COM in
/// multithreaded mode, and a thread another call already set to single-threaded fails with RPC_E_CHANGED_MODE.
#[cfg(any(windows, target_os = "linux"))]
fn on_mic_thread(open: impl FnOnce() -> Result<cpal::Stream, MicError> + Send + 'static) -> Result<Source, MicError> {
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || match open() {
        Ok(stream) => {
            let _ = tx.send(Ok(()));
            while !stop2.load(Ordering::Relaxed) {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            drop(stream);
        }
        Err(e) => {
            let _ = tx.send(Err(e));
        }
    });
    rx.recv().map_err(|_| MicError::new("failed", "mic thread ended"))??;
    Ok(Source { _stream: None, stop })
}

#[cfg(any(windows, target_os = "linux"))]
pub fn open_mic(sink: Sink) -> Result<Source, MicError> {
    use cpal::traits::StreamTrait;
    on_mic_thread(move || {
        let stream = build_mic(sink)?;
        stream.play().map_err(open_failed)?;
        log("microphone on");
        Ok(stream)
    })
}

/// Whether the microphone opens, without recording from it: Windows refuses at this point when it's blocked.
#[cfg(any(windows, target_os = "linux"))]
pub fn mic_opens() -> bool {
    let (tx, _rx) = mpsc::channel();
    on_mic_thread(move || build_mic(Sink::new(Arc::default(), tx))).map_err(|e| log(&format!("microphone: {} ({})", e.detail, e.reason))).is_ok()
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn mic_opens() -> bool {
    false
}

/// The microphone's stream, opened but not started.
#[cfg(any(windows, target_os = "linux"))]
fn build_mic(mut sink: Sink) -> Result<cpal::Stream, MicError> {
    use cpal::traits::DeviceTrait;
    use cpal::{FromSample, SampleFormat, SizedSample, I24, U24};

    fn build<T>(dev: &cpal::Device, cfg: cpal::StreamConfig, mut sink: Sink, err_tx: Sender<Ev>) -> Result<cpal::Stream, cpal::Error>
    where
        T: SizedSample,
        f32: FromSample<T>,
    {
        let mut tmp = Vec::new();
        dev.build_input_stream::<T, _, _>(
            cfg,
            move |data: &[T], _| {
                tmp.clear();
                tmp.extend(data.iter().map(|&s| s.to_sample::<f32>()));
                sink.feed(&tmp);
            },
            move |e| {
                if let Some(p) = mic_problem(&e, false) {
                    let _ = err_tx.send(Ev::AudioFailed(p));
                }
            },
            None,
        )
    }

    let dev = pick_input_device()?;
    let supported = dev.default_input_config().map_err(open_failed)?;
    sink.start(supported.sample_rate(), supported.channels() as usize);
    let err_tx = sink.tx.clone();
    let format = supported.sample_format();
    let cfg: cpal::StreamConfig = supported.into();
    let stream = match format {
        SampleFormat::F32 => build::<f32>(&dev, cfg, sink, err_tx),
        SampleFormat::F64 => build::<f64>(&dev, cfg, sink, err_tx),
        SampleFormat::I8 => build::<i8>(&dev, cfg, sink, err_tx),
        SampleFormat::I16 => build::<i16>(&dev, cfg, sink, err_tx),
        // 24-bit mics (some USB and studio interfaces) come through as I24.
        SampleFormat::I24 => build::<I24>(&dev, cfg, sink, err_tx),
        SampleFormat::I32 => build::<i32>(&dev, cfg, sink, err_tx),
        SampleFormat::I64 => build::<i64>(&dev, cfg, sink, err_tx),
        SampleFormat::U8 => build::<u8>(&dev, cfg, sink, err_tx),
        SampleFormat::U16 => build::<u16>(&dev, cfg, sink, err_tx),
        SampleFormat::U24 => build::<U24>(&dev, cfg, sink, err_tx),
        SampleFormat::U32 => build::<u32>(&dev, cfg, sink, err_tx),
        other => return Err(MicError::new("failed", format!("unsupported sample format {other:?}"))),
    };
    stream.map_err(open_failed)
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn open_mic(_sink: Sink) -> Result<Source, MicError> {
    Err(MicError::new("failed", "the microphone is only wired up on Windows and Linux (use --test-audio)"))
}

/// Dev stand-in for Live capture: streams a WAV as 20 ms 16 kHz PCM16 LE JSON IPC frames (no disk writes).
pub fn play_live_file(path: &Path) -> Result<Source, String> {
    let (samples, _) = read_wav(path)?;
    let (frame_tx, frame_rx) = mpsc::sync_channel(LIVE_QUEUE_FRAMES);
    spawn_pcm_emitter(frame_rx);
    let mut sink = LiveSink::new(frame_tx);
    sink.start(RATE, 1);
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    std::thread::spawn(move || {
        let silence = vec![0.0f32; LIVE_FRAME_SAMPLES];
        let mut i = 0;
        while !stop2.load(Ordering::Relaxed) {
            let piece = if i < samples.len() {
                &samples[i..(i + LIVE_FRAME_SAMPLES).min(samples.len())]
            } else {
                &silence[..]
            };
            let _ = sink.feed(piece);
            i += LIVE_FRAME_SAMPLES;
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    });
    Ok(Source {
        #[cfg(any(windows, target_os = "linux"))]
        _stream: None,
        stop,
    })
}

/// Opens the selected (or default) microphone for continuous 16 kHz PCM16 LE streaming over IPC.
/// Reuses `pick_input_device`, `Resampler`, and `mic_problem`. Audio is never written to disk;
/// dropping the returned `Source` closes the stream and stops the emitter thread cleanly.
#[cfg(any(windows, target_os = "linux"))]
pub fn open_live_mic(on_error: impl Fn(MicError) + Send + 'static) -> Result<Source, MicError> {
    on_mic_thread(move || live_stream(on_error))
}

#[cfg(any(windows, target_os = "linux"))]
fn live_stream(on_error: impl Fn(MicError) + Send + 'static) -> Result<cpal::Stream, MicError> {
    use cpal::traits::{DeviceTrait, StreamTrait};
    use cpal::{FromSample, SampleFormat, SizedSample, I24, U24};

    fn build_live<T>(
        dev: &cpal::Device,
        cfg: cpal::StreamConfig,
        mut sink: LiveSink,
        on_error: impl Fn(MicError) + Send + 'static,
    ) -> Result<cpal::Stream, cpal::Error>
    where
        T: SizedSample,
        f32: FromSample<T>,
    {
        let mut tmp = Vec::new();
        dev.build_input_stream::<T, _, _>(
            cfg,
            move |data: &[T], _| {
                tmp.clear();
                tmp.extend(data.iter().map(|&s| s.to_sample::<f32>()));
                let _ = sink.feed(&tmp);
            },
            move |e| {
                if let Some(p) = mic_problem(&e, false) {
                    on_error(p);
                }
            },
            None,
        )
    }

    let dev = pick_input_device()?;
    let supported = dev.default_input_config().map_err(open_failed)?;
    let (frame_tx, frame_rx) = mpsc::sync_channel(LIVE_QUEUE_FRAMES);
    let mut sink = LiveSink::new(frame_tx);
    sink.start(supported.sample_rate(), supported.channels() as usize);
    let format = supported.sample_format();
    let cfg: cpal::StreamConfig = supported.into();
    let stream = match format {
        SampleFormat::F32 => build_live::<f32>(&dev, cfg, sink, on_error),
        SampleFormat::F64 => build_live::<f64>(&dev, cfg, sink, on_error),
        SampleFormat::I8 => build_live::<i8>(&dev, cfg, sink, on_error),
        SampleFormat::I16 => build_live::<i16>(&dev, cfg, sink, on_error),
        SampleFormat::I24 => build_live::<I24>(&dev, cfg, sink, on_error),
        SampleFormat::I32 => build_live::<i32>(&dev, cfg, sink, on_error),
        SampleFormat::I64 => build_live::<i64>(&dev, cfg, sink, on_error),
        SampleFormat::U8 => build_live::<u8>(&dev, cfg, sink, on_error),
        SampleFormat::U16 => build_live::<u16>(&dev, cfg, sink, on_error),
        SampleFormat::U24 => build_live::<U24>(&dev, cfg, sink, on_error),
        SampleFormat::U32 => build_live::<u32>(&dev, cfg, sink, on_error),
        other => return Err(MicError::new("failed", format!("unsupported sample format {other:?}"))),
    }
    .map_err(open_failed)?;
    stream.play().map_err(open_failed)?;
    // Start emitter only after stream.play() succeeds so failures never leave an extra thread.
    spawn_pcm_emitter(frame_rx);
    log("live microphone on (16 kHz PCM16 LE, 20 ms frames)");
    Ok(stream)
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn open_live_mic(_on_error: impl Fn(MicError) + Send + 'static) -> Result<Source, MicError> {
    Err(MicError::new("failed", "the microphone is only wired up on Windows and Linux (use --test-audio)"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_48k_to_16k_in_any_chunking() {
        let input: Vec<f32> = (0..48_000).map(|i| (i as f32 * 0.001).sin()).collect();
        let mut whole = Vec::new();
        Resampler::new(48_000).push(&input, &mut whole);
        let mut pieces = Vec::new();
        let mut r = Resampler::new(48_000);
        for c in input.chunks(441) {
            r.push(c, &mut pieces);
        }
        assert!((15_990..=16_000).contains(&whole.len()), "{}", whole.len());
        assert_eq!(whole, pieces);
        // A slow sine survives the box filter almost unchanged.
        assert!((whole[8000] - input[24_000]).abs() < 0.01);
    }

    #[test]
    fn resamples_44k1_and_passes_16k_through() {
        let mut out = Vec::new();
        Resampler::new(44_100).push(&vec![0.5; 44_100], &mut out);
        assert!((15_990..=16_000).contains(&out.len()), "{}", out.len());
        assert!(out.iter().all(|s| (s - 0.5).abs() < 1e-6));
        let mut same = Vec::new();
        Resampler::new(16_000).push(&[0.1, 0.2, 0.3], &mut same);
        assert_eq!(same, vec![0.1, 0.2, 0.3]);
    }

    // Each failure gets the reason the user is told; glitches must not end a take ("I can't find a microphone").
    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn mic_errors_get_a_reason_and_glitches_are_ignored() {
        use cpal::{Error, ErrorKind};
        for kind in [ErrorKind::Xrun, ErrorKind::RealtimeDenied, ErrorKind::DeviceChanged] {
            assert_eq!(mic_problem(&kind.into(), false), None, "{kind:?} mid-take is a glitch");
        }
        let reason = |e: Error, opening| mic_problem(&e, opening).map(|p| p.reason);
        assert_eq!(reason(ErrorKind::DeviceBusy.into(), true), Some("busy"));
        assert_eq!(reason(ErrorKind::PermissionDenied.into(), true), Some("blocked"));
        // How cpal words E_ACCESSDENIED from WASAPI (an io::Error from the HRESULT).
        let denied = std::io::Error::from_raw_os_error(0x8007_0005_u32 as i32).to_string();
        assert_eq!(reason(Error::with_message(ErrorKind::BackendError, denied), true), Some("blocked"));
        assert_eq!(reason(ErrorKind::DeviceNotAvailable.into(), true), Some("missing"));
        assert_eq!(reason(ErrorKind::DeviceNotAvailable.into(), false), Some("lost"), "unplugged mid-take");
        assert_eq!(reason(ErrorKind::StreamInvalidated.into(), false), Some("lost"));
        let other = mic_problem(&Error::with_message(ErrorKind::BackendError, "boom"), true).expect("a failure");
        assert_eq!((other.reason, other.detail.as_str()), ("failed", "boom"));
        assert_eq!(open_failed(ErrorKind::Xrun.into()).reason, "failed", "nothing that stops opening is ignored");
    }

    #[test]
    fn f32_to_pcm16_le_handles_signs_clamping_non_finite_and_endianness() {
        let mut out = Vec::new();
        f32_to_pcm16_le(&[0.0, 1.0, -1.0, 0.5, -0.5, 2.5, -2.5, f32::NAN, f32::INFINITY, f32::NEG_INFINITY], &mut out);
        assert_eq!(out.len(), 20);
        let decoded: Vec<i16> = out.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        assert_eq!(decoded, vec![0, 32767, -32768, 16384, -16384, 32767, -32768, 0, 0, 0]);
        // Explicitly verify little-endian byte ordering for 1.0 (0x7FFF) and -1.0 (0x8000).
        assert_eq!(&out[2..4], &[0xFF, 0x7F]);
        assert_eq!(&out[4..6], &[0x00, 0x80]);
    }

    #[test]
    fn base64_encode_matches_rfc4648_vectors() {
        for (input, expected) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
            ("fooba", "Zm9vYmE="),
            ("foobar", "Zm9vYmFy"),
        ] {
            assert_eq!(base64_encode(input.as_bytes()), expected, "input={input:?}");
        }
    }

    #[test]
    fn live_sink_frames_20ms_chunks_and_carries_incomplete_samples() {
        let (tx, rx) = mpsc::sync_channel(LIVE_QUEUE_FRAMES);
        let mut sink = LiveSink::new(tx);
        sink.start(RATE, 1);

        // 100 samples: incomplete frame is held, nothing emitted yet.
        assert_eq!(sink.feed(&vec![0.25; 100]), 0);
        assert_eq!(sink.pending_len(), 100);
        assert!(rx.try_recv().is_err());

        // Add 250 samples (total 350): 1 complete 320-sample frame emitted, 30 carried over.
        assert_eq!(sink.feed(&vec![0.25; 250]), 1);
        assert_eq!(sink.pending_len(), 30);
        let frame = rx.try_recv().expect("one 20 ms frame");
        assert_eq!(frame.len(), LIVE_FRAME_BYTES);
        assert_eq!(frame.len(), 640);

        // Add 610 samples (total 640): exactly 2 complete frames emitted, 0 left over.
        assert_eq!(sink.feed(&vec![-0.25; 610]), 2);
        assert_eq!(sink.pending_len(), 0);
        let f2 = rx.try_recv().expect("second frame");
        let f3 = rx.try_recv().expect("third frame");
        assert_eq!(f2.len(), 640);
        assert_eq!(f3.len(), 640);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn live_sink_resamples_stereo_48k_to_16k_and_never_blocks_on_full_queue() {
        let (tx, rx) = mpsc::sync_channel(2);
        let mut sink = LiveSink::new(tx);
        sink.start(48_000, 2);

        // 48 kHz stereo: 1,920 stereo frames (3,840 samples) -> ~640 mono 16 kHz samples (~2 frames).
        let input: Vec<f32> = (0..1_920).flat_map(|_| [0.5_f32, -0.5_f32]).collect();
        let _ = sink.feed(&input);
        let first = rx.try_recv().expect("first resampled frame");
        assert_eq!(first.len(), LIVE_FRAME_BYTES);
        // Opposite L/R channels average to silence (0).
        assert!(first.chunks_exact(2).all(|b| i16::from_le_bytes([b[0], b[1]]) == 0));

        // Fill queue past capacity: feed() must drop excess frames without blocking or panicking.
        let loud = vec![0.5_f32; 48_000 * 2];
        let _ = sink.feed(&loud);
        let msg = pcm_message(&first);
        assert_eq!(msg["type"], "pcm");
        assert_eq!(msg["data"].as_str().map(str::len), Some(first.len().div_ceil(3) * 4));
    }

    #[test]
    fn one_second_of_any_mic_rate_goes_out_as_one_second_at_16k() {
        for (rate, channels) in [(16_000, 1), (44_100, 2), (48_000, 1), (48_000, 2)] {
            let (tx, rx) = mpsc::sync_channel(200);
            let mut sink = LiveSink::new(tx);
            sink.start(rate, channels);
            // 10 ms callbacks, as a real mic delivers them.
            for _ in 0..100 {
                sink.feed(&vec![0.5; rate as usize / 100 * channels]);
            }
            let frames: Vec<Vec<u8>> = rx.try_iter().collect();
            assert!((49..=50).contains(&frames.len()), "{rate} Hz x{channels}: {} frames of 20 ms", frames.len());
            assert!(frames.iter().all(|f| f.len() == LIVE_FRAME_BYTES));
            // The level survives the mix and the resampling.
            assert!(frames.concat().chunks_exact(2).all(|b| (16_380..=16_388).contains(&i16::from_le_bytes([b[0], b[1]]))), "{rate} Hz x{channels}");
        }
    }
}
