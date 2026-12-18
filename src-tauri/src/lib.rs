// Coque Tauri de l'application : commandes audio (liste des périphériques,
// écoute du micro, tonalité de test), installation des modèles et branchement du front.

use std::collections::{HashSet, VecDeque};
use std::ffi::OsStr;
use std::fs;
use std::io::{Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig};
use serde::Serialize;
use sherpa_onnx::{
    LinearResampler, OfflineCanaryModelConfig, OfflineCohereTranscribeModelConfig,
    OfflineDolphinModelConfig, OfflineFireRedAsrModelConfig, OfflineFunASRNanoModelConfig,
    OfflineMoonshineModelConfig, OfflineOmnilingualAsrCtcModelConfig,
    OfflineParaformerModelConfig, OfflineQwen3ASRModelConfig, OfflineRecognizer,
    OfflineRecognizerConfig, OfflineSenseVoiceModelConfig, OfflineTransducerModelConfig,
    OfflineWhisperModelConfig, OnlineRecognizer, OnlineRecognizerConfig, OnlineStream,
    OnlineTransducerModelConfig,
};
use tauri::{AppHandle, Emitter, Manager, State};

/// Événements envoyés au front.
const LEVEL_EVENT: &str = "mic-level";
const MIC_ERROR_EVENT: &str = "mic-error";
const HEADPHONES_ERROR_EVENT: &str = "headphones-error";
const TRANSCRIPTION_EVENT: &str = "transcription";
const MODEL_INSTALL_EVENT: &str = "model-install";
const MODEL_LOAD_EVENT: &str = "model-load";

/// Fréquence attendue par le modèle Parakeet (16 kHz mono).
const TRANSCRIPTION_SAMPLE_RATE: i32 = 16_000;

/// Période d'envoi du niveau du micro (~30 images par seconde).
const LEVEL_INTERVAL: Duration = Duration::from_millis(33);

/// Plancher du vumètre : un signal plus faible que -55 dB est affiché à zéro.
const LEVEL_FLOOR_DB: f32 = 55.0;

/// Tonalité de test du casque.
const TEST_TONE_HZ: f32 = 660.0;
const TEST_TONE_SECONDS: f32 = 0.4;
const TEST_TONE_DURATION_MS: u64 = 700;

#[derive(Clone, Copy, PartialEq, Eq)]
enum CaptureSource {
    Mic,
    Headphones,
}

impl CaptureSource {
    fn key(self) -> &'static str {
        match self {
            CaptureSource::Mic => "mic",
            CaptureSource::Headphones => "headphones",
        }
    }

    /// Événement envoyé au front quand la capture ne peut pas démarrer.
    fn error_event(self) -> &'static str {
        match self {
            CaptureSource::Mic => MIC_ERROR_EVENT,
            CaptureSource::Headphones => HEADPHONES_ERROR_EVENT,
        }
    }
}

#[derive(Default)]
struct AudioState {
    mic: Mutex<Option<CaptureSession>>,
    headphones: Mutex<Option<CaptureSession>>,
    next_token: AtomicU64,
}

impl AudioState {
    fn slot(&self, source: CaptureSource) -> &Mutex<Option<CaptureSession>> {
        match source {
            CaptureSource::Mic => &self.mic,
            CaptureSource::Headphones => &self.headphones,
        }
    }
}

struct CaptureSession {
    token: u64,
    stop: mpsc::Sender<()>,
    thread: JoinHandle<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioDeviceInfo {
    id: String,
    name: String,
    is_default: bool,
}

#[derive(Serialize)]
struct AudioDevices {
    inputs: Vec<AudioDeviceInfo>,
    outputs: Vec<AudioDeviceInfo>,
}

fn device_name(device: &cpal::Device) -> String {
    device
        .name()
        .unwrap_or_else(|_| "Unknown device".to_string())
}

/// Liste les entrées et sorties audio. cpal n'expose pas d'identifiant stable :
/// le nom du périphérique sert d'identifiant (le premier du même nom est pris).
#[tauri::command]
fn list_audio_devices() -> Result<AudioDevices, String> {
    let host = cpal::default_host();
    let default_input = host.default_input_device().map(|d| device_name(&d));
    let default_output = host.default_output_device().map(|d| device_name(&d));

    let mut seen_inputs = std::collections::HashSet::new();
    let inputs = host
        .input_devices()
        .map_err(|err| format!("Cannot list microphones: {err}"))?
        .filter_map(|device| {
            let name = device_name(&device);
            // Deux périphériques du même nom partagent le même identifiant.
            if !seen_inputs.insert(name.clone()) {
                return None;
            }
            let is_default = default_input.as_deref() == Some(name.as_str());
            Some(AudioDeviceInfo {
                id: name.clone(),
                name,
                is_default,
            })
        })
        .collect();

    let mut seen_outputs = std::collections::HashSet::new();
    let outputs = host
        .output_devices()
        .map_err(|err| format!("Cannot list headphones: {err}"))?
        .filter_map(|device| {
            let name = device_name(&device);
            if !seen_outputs.insert(name.clone()) {
                return None;
            }
            let is_default = default_output.as_deref() == Some(name.as_str());
            Some(AudioDeviceInfo {
                id: name.clone(),
                name,
                is_default,
            })
        })
        .collect();

    Ok(AudioDevices { inputs, outputs })
}

fn pick_input(host: &cpal::Host, id: Option<&str>) -> Result<cpal::Device, String> {
    match id {
        Some(id) => host
            .input_devices()
            .map_err(|err| format!("Cannot list microphones: {err}"))?
            .find(|device| device_name(device) == id)
            .ok_or_else(|| {
                "The selected microphone was not found. Pick it again in Options.".to_string()
            }),
        None => host
            .default_input_device()
            .ok_or_else(|| "No microphone found.".to_string()),
    }
}

fn pick_output(host: &cpal::Host, id: Option<&str>) -> Result<cpal::Device, String> {
    match id {
        Some(id) => host
            .output_devices()
            .map_err(|err| format!("Cannot list headphones: {err}"))?
            .find(|device| device_name(device) == id)
            .ok_or_else(|| {
                "The selected headphones were not found. Pick them again in Options.".to_string()
            }),
        None => host
            .default_output_device()
            .ok_or_else(|| "No headphones found.".to_string()),
    }
}

/// Convertit un niveau RMS en hauteur de vumètre (0 à 1), sur une échelle en dB.
fn rms_to_level(rms: f32) -> f32 {
    if rms <= 1e-5 {
        return 0.0;
    }
    let db = 20.0 * rms.log10();
    ((db + LEVEL_FLOOR_DB) / LEVEL_FLOOR_DB).clamp(0.0, 1.0)
}

/// Construit le flux de capture : calcule le niveau RMS pour le vumètre et
/// envoie les échantillons mono au thread de transcription.
fn build_capture_stream<T>(
    device: &cpal::Device,
    config: &StreamConfig,
    channels: usize,
    level: Arc<AtomicU32>,
    samples_tx: mpsc::Sender<Vec<f32>>,
) -> Result<Stream, cpal::BuildStreamError>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    device.build_input_stream(
        config,
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            if data.is_empty() {
                return;
            }
            let mut mono = Vec::with_capacity(data.len() / channels + 1);
            let mut sum_sq = 0.0f32;
            for frame in data.chunks(channels) {
                let mut sum = 0.0f32;
                for &sample in frame {
                    let value: f32 = f32::from_sample(sample);
                    sum += value;
                }
                let value = sum / frame.len() as f32;
                sum_sq += value * value;
                mono.push(value);
            }
            let rms = (sum_sq / mono.len().max(1) as f32).sqrt();
            level.store(rms_to_level(rms).to_bits(), Ordering::Relaxed);
            let _ = samples_tx.send(mono);
        },
        |err| eprintln!("[brume] audio capture stream error: {err}"),
        None,
    )
}

fn build_capture_stream_for(
    device: &cpal::Device,
    config: &StreamConfig,
    format: SampleFormat,
    channels: usize,
    level: Arc<AtomicU32>,
    samples_tx: mpsc::Sender<Vec<f32>>,
) -> Result<Stream, String> {
    let result = match format {
        SampleFormat::F32 => {
            build_capture_stream::<f32>(device, config, channels, level, samples_tx)
        }
        SampleFormat::I16 => {
            build_capture_stream::<i16>(device, config, channels, level, samples_tx)
        }
        SampleFormat::U16 => {
            build_capture_stream::<u16>(device, config, channels, level, samples_tx)
        }
        SampleFormat::I32 => {
            build_capture_stream::<i32>(device, config, channels, level, samples_tx)
        }
        SampleFormat::U8 => {
            build_capture_stream::<u8>(device, config, channels, level, samples_tx)
        }
        SampleFormat::I8 => {
            build_capture_stream::<i8>(device, config, channels, level, samples_tx)
        }
        SampleFormat::F64 => {
            build_capture_stream::<f64>(device, config, channels, level, samples_tx)
        }
        other => return Err(format!("Unsupported audio sample format: {other:?}")),
    };
    result.map_err(|err| format!("Cannot open audio capture: {err}"))
}

/// Découpage de la parole en phrases : un segment se termine après ~700 ms de
/// silence, ou au bout de 20 s. Un bruit court ne déclenche pas de segment.
const FRAME_SAMPLES: usize = 320; // 20 ms à 16 kHz
const PRE_ROLL_FRAMES: usize = 15; // 300 ms gardés avant le début de la parole
const MIN_SILENCE_FRAMES: usize = 35; // 700 ms de silence
const MAX_UTTERANCE_FRAMES: usize = 1000; // 20 s maximum

/// Réglages de détection de la parole, selon le filtre de bruit choisi dans
/// Options (« sensitive », « balanced » ou « strong »). Un seuil avancé en dB
/// remplace le seuil du mode.
#[derive(Clone, Copy)]
struct SpeechTuning {
    min_threshold: f32,
    noise_multiplier: f32,
    release_ratio: f32,
    min_voiced_frames: usize,
}

fn speech_tuning(noise_filter: Option<&str>, threshold_db: Option<f32>) -> SpeechTuning {
    let mut tuning = match noise_filter
        .unwrap_or("balanced")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "sensitive" => SpeechTuning {
            min_threshold: 0.005,
            noise_multiplier: 2.2,
            release_ratio: 0.6,
            min_voiced_frames: 5,
        },
        "strong" => SpeechTuning {
            min_threshold: 0.020,
            noise_multiplier: 6.0,
            release_ratio: 0.75,
            min_voiced_frames: 12,
        },
        _ => SpeechTuning {
            min_threshold: 0.010,
            noise_multiplier: 4.0,
            release_ratio: 0.7,
            min_voiced_frames: 8,
        },
    };
    // Seuil avancé précis en dBFS : il remplace le seuil du mode et désactive
    // l'adaptation au bruit de fond, pour que le seuil choisi soit respecté.
    if let Some(db) = threshold_db {
        let db = db.clamp(-80.0, -10.0);
        tuning.min_threshold = 10f32.powf(db / 20.0);
        tuning.noise_multiplier = 0.0;
    }
    tuning
}

/// Porte de bruit pour les modèles en continu (streaming) : les trames trop
/// faibles sont remplacées par du silence pour que le modèle n'invente pas de
/// parole quand il n'y a qu'un bruit de fond.
struct NoiseGate {
    tuning: SpeechTuning,
    noise_floor: f32,
    pending: Vec<f32>,
}

impl NoiseGate {
    fn new(tuning: SpeechTuning) -> Self {
        Self {
            tuning,
            noise_floor: 0.004,
            pending: Vec::new(),
        }
    }

    fn process(&mut self, samples: &[f32]) -> Vec<f32> {
        self.pending.extend_from_slice(samples);
        let mut out = Vec::with_capacity(self.pending.len());
        let mut offset = 0;
        while offset + FRAME_SAMPLES <= self.pending.len() {
            let frame = &self.pending[offset..offset + FRAME_SAMPLES];
            offset += FRAME_SAMPLES;
            let rms = frame_rms(frame);
            let threshold = (self.noise_floor * self.tuning.noise_multiplier)
                .max(self.tuning.min_threshold);
            if rms >= threshold * self.tuning.release_ratio {
                out.extend_from_slice(frame);
            } else {
                self.noise_floor = self.noise_floor * 0.97 + rms * 0.03;
                out.resize(out.len() + FRAME_SAMPLES, 0.0);
            }
        }
        if offset > 0 {
            self.pending.drain(..offset);
        }
        out
    }
}

struct SpeechSegmenter {
    pending: Vec<f32>,
    pre_roll: Vec<Vec<f32>>,
    current: Vec<f32>,
    in_speech: bool,
    voiced_frames: usize,
    silent_tail: usize,
    noise_floor: f32,
    tuning: SpeechTuning,
}

impl SpeechSegmenter {
    fn new(tuning: SpeechTuning) -> Self {
        Self {
            pending: Vec::new(),
            pre_roll: Vec::new(),
            current: Vec::new(),
            in_speech: false,
            voiced_frames: 0,
            silent_tail: 0,
            noise_floor: 0.004,
            tuning,
        }
    }

    /// Ajoute des échantillons à 16 kHz et renvoie les phrases terminées.
    fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        let mut finished = Vec::new();
        self.pending.extend_from_slice(samples);
        let mut offset = 0;
        while offset + FRAME_SAMPLES <= self.pending.len() {
            let frame = self.pending[offset..offset + FRAME_SAMPLES].to_vec();
            offset += FRAME_SAMPLES;
            self.process_frame(frame, &mut finished);
        }
        if offset > 0 {
            self.pending.drain(..offset);
        }
        finished
    }

    fn process_frame(&mut self, frame: Vec<f32>, finished: &mut Vec<Vec<f32>>) {
        let rms = frame_rms(&frame);
        let threshold = (self.noise_floor * self.tuning.noise_multiplier)
            .max(self.tuning.min_threshold);

        if !self.in_speech {
            if rms >= threshold {
                self.in_speech = true;
                self.voiced_frames = 1;
                self.silent_tail = 0;
                self.current.clear();
                for pre in self.pre_roll.drain(..) {
                    self.current.extend_from_slice(&pre);
                }
                self.current.extend_from_slice(&frame);
            } else {
                self.noise_floor = self.noise_floor * 0.97 + rms * 0.03;
                if self.pre_roll.len() >= PRE_ROLL_FRAMES {
                    self.pre_roll.remove(0);
                }
                self.pre_roll.push(frame);
            }
            return;
        }

        self.current.extend_from_slice(&frame);
        if rms >= threshold * self.tuning.release_ratio {
            self.voiced_frames += 1;
            self.silent_tail = 0;
        } else {
            self.silent_tail += 1;
        }

        let frames = self.current.len() / FRAME_SAMPLES;
        if self.silent_tail >= MIN_SILENCE_FRAMES || frames >= MAX_UTTERANCE_FRAMES {
            self.flush(finished);
        }
    }

    fn flush(&mut self, finished: &mut Vec<Vec<f32>>) {
        if self.in_speech && self.voiced_frames >= self.tuning.min_voiced_frames {
            finished.push(std::mem::take(&mut self.current));
        } else {
            self.current.clear();
        }
        self.in_speech = false;
        self.voiced_frames = 0;
        self.silent_tail = 0;
    }

    /// Termine la phrase en cours quand la capture s'arrête.
    fn finish(&mut self) -> Option<Vec<f32>> {
        let mut finished = Vec::new();
        if self.in_speech {
            self.flush(&mut finished);
        }
        finished.pop()
    }
}

fn frame_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|value| value * value).sum();
    (sum / samples.len() as f32).sqrt()
}

/// Événement de transcription envoyé au front.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptionEvent {
    /// « mic » (Toi) ou « headphones » (Eux).
    source: &'static str,
    text: String,
    /// Vrai pour une phrase terminée, faux pour un texte provisoire (streaming).
    is_final: bool,
}

fn emit_transcription(app: &AppHandle, source: CaptureSource, text: &str, is_final: bool) {
    let _ = app.emit(
        TRANSCRIPTION_EVENT,
        TranscriptionEvent {
            source: source.key(),
            text: text.to_string(),
            is_final,
        },
    );
}

/// Famille de modèle de transcription (détermine la config sherpa-onnx).
#[derive(Clone, Copy, PartialEq, Eq)]
enum SttKind {
    ParakeetInt8,
    ParakeetRedux,
    Canary,
    SenseVoice,
    Cohere,
    Qwen3,
    MoonshineV1,
    MoonshineV2,
    Whisper,
    FunAsrNano,
    Paraformer,
    Omnilingual,
    FireRedAsr,
    Dolphin,
    StreamingZipformer2,
    StreamingZipformer,
    NemotronEn,
    Nemotron35,
    Vosk,
}

impl SttKind {
    fn is_online(self) -> bool {
        matches!(
            self,
            SttKind::StreamingZipformer2
                | SttKind::StreamingZipformer
                | SttKind::NemotronEn
                | SttKind::Nemotron35
                | SttKind::Vosk
        )
    }
}

/// Famille du modèle de transcription d'après son identifiant de bibliothèque.
fn stt_kind(model_id: &str) -> Option<SttKind> {
    match model_id {
        "parakeet-tdt-0.6b-v3" | "parakeet-tdt-0.6b-v2" => Some(SttKind::ParakeetInt8),
        "parakeet-tdt-0.6b-redux" => Some(SttKind::ParakeetRedux),
        "canary-180m-flash" => Some(SttKind::Canary),
        "sensevoice-small-int8" | "sensevoice-small-fp32" => Some(SttKind::SenseVoice),
        "cohere-transcribe-nano-int8" | "cohere-transcribe-nano-fp32" => Some(SttKind::Cohere),
        "qwen3-asr-0.6b" | "qwen3-asr-1.7b" => Some(SttKind::Qwen3),
        "moonshine-tiny-en-int8" | "moonshine-base-en-int8" => Some(SttKind::MoonshineV1),
        id if id.starts_with("moonshine-v2-") => Some(SttKind::MoonshineV2),
        id if id.starts_with("whisper-") => Some(SttKind::Whisper),
        "funasr-nano-int8" => Some(SttKind::FunAsrNano),
        "paraformer-zh-int8" => Some(SttKind::Paraformer),
        "omnilingual-asr-1b-int8" => Some(SttKind::Omnilingual),
        "fireredasr-large-zh-en" => Some(SttKind::FireRedAsr),
        "dolphin-base-multi-int8" | "dolphin-small-multi-int8" => Some(SttKind::Dolphin),
        "zipformer-streaming-fr-kroko"
        | "zipformer-streaming-en-kroko"
        | "zipformer-streaming-de-kroko"
        | "zipformer-streaming-ru-vosk-int8"
        | "zipformer-streaming-zh-int8" => Some(SttKind::StreamingZipformer2),
        "zipformer-streaming-fr-2023"
        | "zipformer-streaming-en-2023"
        | "zipformer-streaming-bilingual-zh-en" => Some(SttKind::StreamingZipformer),
        "nemotron-streaming-en-0.6b-int8" => Some(SttKind::NemotronEn),
        "nemotron-3.5-streaming-0.6b-int8" => Some(SttKind::Nemotron35),
        id if id.starts_with("vosk-") => Some(SttKind::Vosk),
        _ => None,
    }
}

fn app_language(language: Option<&str>) -> Option<String> {
    let value = language?.trim().to_lowercase();
    if value.is_empty() || value == "auto" {
        None
    } else {
        Some(value)
    }
}

/// Canary ne prend que l'anglais, l'espagnol, l'allemand et le français.
fn canary_language(language: Option<&str>) -> &'static str {
    match app_language(language).as_deref() {
        Some("en") => "en",
        Some("es") => "es",
        Some("de") => "de",
        Some("fr") => "fr",
        _ => "en",
    }
}

const WHISPER_LANGUAGES: &[&str] = &[
    "en", "zh", "de", "es", "ru", "ko", "fr", "ja", "pt", "tr", "pl", "ca", "nl", "ar", "sv", "it",
    "id", "hi", "fi", "vi", "he", "uk", "el", "ms", "cs", "ro", "da", "hu", "ta", "no", "th", "ur",
    "hr", "bg", "lt", "la", "mi", "ml", "cy", "sk", "te", "fa", "lv", "bn", "sr", "az", "sl", "kn",
    "et", "mk", "br", "eu", "is", "hy", "ne", "mn", "bs", "kk", "sq", "sw", "gl", "mr", "pa", "si",
    "km", "sn", "yo", "so", "af", "oc", "ka", "be", "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo",
    "ht", "ps", "tk", "nn", "mt", "sa", "lb", "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha",
    "ba", "jw", "su", "yue",
];

fn whisper_language(language: Option<&str>) -> Option<&'static str> {
    let lang = app_language(language)?;
    WHISPER_LANGUAGES
        .iter()
        .copied()
        .find(|code| *code == lang.as_str())
}

/// Cohere Transcribe accepte 14 langues ; l'anglais sert de repli.
fn cohere_language(language: Option<&str>) -> &'static str {
    match app_language(language).as_deref() {
        Some("ar") => "ar",
        Some("de") => "de",
        Some("el") => "el",
        Some("en") => "en",
        Some("es") => "es",
        Some("fr") => "fr",
        Some("it") => "it",
        Some("ja") => "ja",
        Some("ko") => "ko",
        Some("nl") => "nl",
        Some("pl") => "pl",
        Some("pt") => "pt",
        Some("vi") => "vi",
        Some("zh") => "zh",
        _ => "en",
    }
}

/// Nemotron 3.5 : langues prêtes à l'emploi, sinon détection automatique.
fn nemotron35_language(language: Option<&str>) -> &'static str {
    match app_language(language).as_deref() {
        Some("en") => "en",
        Some("es") => "es",
        Some("fr") => "fr",
        Some("it") => "it",
        Some("pt") => "pt",
        Some("nl") => "nl",
        Some("de") => "de",
        Some("tr") => "tr",
        Some("ru") => "ru",
        Some("ar") => "ar",
        Some("hi") => "hi",
        Some("ja") => "ja",
        Some("ko") => "ko",
        Some("vi") => "vi",
        Some("uk") => "uk",
        _ => "auto",
    }
}

/// Seul Canary dépend de la langue au chargement (Whisper, Cohere et
/// Nemotron 3.5 la choisissent par flux audio).
fn recognizer_language_key(kind: SttKind, language: Option<&str>) -> String {
    match kind {
        SttKind::Canary => canary_language(language).to_string(),
        _ => String::new(),
    }
}

enum RecognizerEngine {
    Offline(Arc<Mutex<OfflineRecognizer>>),
    Online(Arc<Mutex<OnlineRecognizer>>),
}

struct LoadedRecognizer {
    model_id: String,
    provider: String,
    language_key: String,
    kind: SttKind,
    engine: RecognizerEngine,
}

fn first_existing_file(dir: &Path, names: &[&str]) -> Option<String> {
    names
        .iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

/// Construit le reconnaisseur hors-ligne (phrase par phrase) du modèle.
fn create_offline_recognizer(
    kind: SttKind,
    model_id: &str,
    dir: &Path,
    provider: &str,
    language: Option<&str>,
) -> Option<OfflineRecognizer> {
    let path = |file: &str| dir.join(file).to_string_lossy().into_owned();
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.tokens = Some(path("tokens.txt"));
    config.model_config.provider = Some(provider.to_string());
    config.model_config.num_threads = recognizer_threads();

    match kind {
        SttKind::ParakeetInt8 => {
            let mut transducer = OfflineTransducerModelConfig::default();
            transducer.encoder = Some(path("encoder.int8.onnx"));
            transducer.decoder = Some(path("decoder.int8.onnx"));
            transducer.joiner = Some(path("joiner.int8.onnx"));
            config.model_config.transducer = transducer;
            config.model_config.model_type = Some("nemo_transducer".to_string());
        }
        SttKind::ParakeetRedux => {
            let mut transducer = OfflineTransducerModelConfig::default();
            transducer.encoder = Some(path("encoder.onnx"));
            transducer.decoder = Some(path("decoder.onnx"));
            transducer.joiner = Some(path("joiner.onnx"));
            config.model_config.transducer = transducer;
            config.model_config.model_type = Some("nemo_transducer".to_string());
        }
        SttKind::Canary => {
            let lang = canary_language(language);
            let mut canary = OfflineCanaryModelConfig::default();
            canary.encoder = Some(path("encoder.int8.onnx"));
            canary.decoder = Some(path("decoder.int8.onnx"));
            canary.src_lang = Some(lang.to_string());
            canary.tgt_lang = Some(lang.to_string());
            canary.use_pnc = true;
            config.model_config.canary = canary;
        }
        SttKind::SenseVoice => {
            let model = if dir.join("model.int8.onnx").is_file() {
                "model.int8.onnx"
            } else {
                "model.onnx"
            };
            let mut sense_voice = OfflineSenseVoiceModelConfig::default();
            sense_voice.model = Some(path(model));
            sense_voice.language = Some("auto".to_string());
            sense_voice.use_itn = true;
            config.model_config.sense_voice = sense_voice;
        }
        SttKind::Cohere => {
            let (encoder, decoder) = if dir.join("cohere-encoder.int8.onnx").is_file() {
                ("cohere-encoder.int8.onnx", "cohere-decoder.int8.onnx")
            } else {
                ("cohere-encoder.onnx", "cohere-decoder.onnx")
            };
            let mut cohere = OfflineCohereTranscribeModelConfig::default();
            cohere.encoder = Some(path(encoder));
            cohere.decoder = Some(path(decoder));
            cohere.language = Some(cohere_language(language).to_string());
            cohere.use_punct = true;
            cohere.use_itn = true;
            config.model_config.cohere_transcribe = cohere;
        }
        SttKind::Qwen3 => {
            config.model_config.tokens = Some(String::new());
            let mut qwen = OfflineQwen3ASRModelConfig::default();
            qwen.conv_frontend = Some(path("conv_frontend.onnx"));
            qwen.encoder = Some(path("encoder.int8.onnx"));
            qwen.decoder = Some(path("decoder.int8.onnx"));
            qwen.tokenizer = Some(path("tokenizer"));
            qwen.max_total_len = 512;
            qwen.max_new_tokens = 512;
            config.model_config.qwen3_asr = qwen;
        }
        SttKind::MoonshineV1 => {
            let mut moonshine = OfflineMoonshineModelConfig::default();
            moonshine.preprocessor = Some(path("preprocess.onnx"));
            moonshine.encoder = Some(path("encode.int8.onnx"));
            moonshine.uncached_decoder = Some(path("uncached_decode.int8.onnx"));
            moonshine.cached_decoder = Some(path("cached_decode.int8.onnx"));
            config.model_config.moonshine = moonshine;
        }
        SttKind::MoonshineV2 => {
            let mut moonshine = OfflineMoonshineModelConfig::default();
            moonshine.encoder = Some(path("encoder_model.ort"));
            moonshine.merged_decoder = Some(path("decoder_model_merged.ort"));
            config.model_config.moonshine = moonshine;
        }
        SttKind::Whisper => {
            let english_only = matches!(
                model_id,
                "whisper-tiny-en" | "whisper-small-en" | "whisper-distil-large-v3"
            );
            let mut whisper = OfflineWhisperModelConfig::default();
            whisper.encoder = Some(path("encoder.int8.onnx"));
            whisper.decoder = Some(path("decoder.int8.onnx"));
            whisper.language = Some(if english_only {
                "en".to_string()
            } else {
                whisper_language(language).unwrap_or("").to_string()
            });
            whisper.task = Some("transcribe".to_string());
            config.model_config.whisper = whisper;
        }
        SttKind::FunAsrNano => {
            config.model_config.tokens = Some(String::new());
            let mut funasr = OfflineFunASRNanoModelConfig::default();
            funasr.encoder_adaptor = Some(path("encoder_adaptor.int8.onnx"));
            funasr.llm = Some(path("llm.int8.onnx"));
            funasr.embedding = Some(path("embedding.int8.onnx"));
            funasr.tokenizer = Some(path("Qwen3-0.6B"));
            config.model_config.funasr_nano = funasr;
        }
        SttKind::Paraformer => {
            let mut paraformer = OfflineParaformerModelConfig::default();
            paraformer.model = Some(path("model.int8.onnx"));
            config.model_config.paraformer = paraformer;
        }
        SttKind::Omnilingual => {
            let mut omnilingual = OfflineOmnilingualAsrCtcModelConfig::default();
            omnilingual.model = Some(path("model.int8.onnx"));
            config.model_config.omnilingual = omnilingual;
        }
        SttKind::FireRedAsr => {
            let mut fire_red = OfflineFireRedAsrModelConfig::default();
            fire_red.encoder = Some(path("encoder.int8.onnx"));
            fire_red.decoder = Some(path("decoder.int8.onnx"));
            config.model_config.fire_red_asr = fire_red;
        }
        SttKind::Dolphin => {
            let mut dolphin = OfflineDolphinModelConfig::default();
            dolphin.model = Some(path("model.int8.onnx"));
            config.model_config.dolphin = dolphin;
        }
        _ => return None,
    }

    OfflineRecognizer::create(&config)
}

/// Construit le reconnaisseur en continu (streaming) du modèle.
fn create_online_recognizer(
    kind: SttKind,
    dir: &Path,
    provider: &str,
) -> Option<OnlineRecognizer> {
    let path = |file: &str| dir.join(file).to_string_lossy().into_owned();
    let mut config = OnlineRecognizerConfig::default();
    config.feat_config.sample_rate = TRANSCRIPTION_SAMPLE_RATE;
    config.feat_config.feature_dim = if kind == SttKind::Nemotron35 { 128 } else { 80 };
    config.decoding_method = Some("greedy_search".to_string());
    config.max_active_paths = 4;
    config.enable_endpoint = true;
    config.rule1_min_trailing_silence = 0.8;
    config.rule2_min_trailing_silence = 2.4;
    config.rule3_min_utterance_length = 20.0;
    config.model_config.provider = Some(provider.to_string());
    config.model_config.num_threads = recognizer_threads();

    if kind == SttKind::Vosk {
        config.model_config.kaldi.model_dir = Some(dir.to_string_lossy().into_owned());
    } else {
        let encoder = first_existing_file(dir, &["encoder.onnx", "encoder.int8.onnx"])?;
        let decoder = first_existing_file(dir, &["decoder.onnx", "decoder.int8.onnx"])?;
        let joiner = first_existing_file(dir, &["joiner.onnx", "joiner.int8.onnx"])?;
        let mut transducer = OnlineTransducerModelConfig::default();
        transducer.encoder = Some(encoder);
        transducer.decoder = Some(decoder);
        transducer.joiner = Some(joiner);
        config.model_config.transducer = transducer;
        config.model_config.tokens = Some(path("tokens.txt"));
        match kind {
            SttKind::StreamingZipformer2 => {
                config.model_config.model_type = Some("zipformer2".to_string());
            }
            SttKind::StreamingZipformer => {
                config.model_config.model_type = Some("zipformer".to_string());
            }
            _ => {}
        }
    }

    OnlineRecognizer::create(&config)
}

/// Session de reconnaissance en continu : un flux sherpa-onnx alimenté par
/// les échantillons 16 kHz du micro ou du casque.
struct OnlineSession {
    recognizer: Arc<Mutex<OnlineRecognizer>>,
    stream: OnlineStream,
    last_partial: String,
}

impl OnlineSession {
    fn new(
        recognizer: Arc<Mutex<OnlineRecognizer>>,
        kind: SttKind,
        language: Option<&str>,
    ) -> Option<Self> {
        let stream = {
            let guard = recognizer.lock().ok()?;
            guard.create_stream()
        };
        if kind == SttKind::Nemotron35 {
            stream.set_option("language", nemotron35_language(language));
        }
        Some(Self {
            recognizer,
            stream,
            last_partial: String::new(),
        })
    }

    fn push(
        &mut self,
        samples: &[f32],
        mut on_partial: impl FnMut(&str),
        mut on_final: impl FnMut(&str),
    ) {
        self.stream.accept_waveform(TRANSCRIPTION_SAMPLE_RATE, samples);
        let guard = match self.recognizer.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        while guard.is_ready(&self.stream) {
            guard.decode(&self.stream);
        }
        let text = guard
            .get_result(&self.stream)
            .map(|result| result.text.trim().to_string())
            .unwrap_or_default();
        let endpoint = guard.is_endpoint(&self.stream);
        if endpoint {
            guard.reset(&self.stream);
        }
        drop(guard);

        if endpoint {
            if !text.is_empty() {
                on_final(&text);
            }
            self.last_partial.clear();
        } else if !text.is_empty() && text != self.last_partial {
            self.last_partial = text.clone();
            on_partial(&text);
        }
    }

    fn finish(&mut self, mut on_final: impl FnMut(&str)) {
        self.stream.input_finished();
        let guard = match self.recognizer.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        while guard.is_ready(&self.stream) {
            guard.decode(&self.stream);
        }
        let text = guard
            .get_result(&self.stream)
            .map(|result| result.text.trim().to_string())
            .unwrap_or_default();
        drop(guard);
        if !text.is_empty() {
            on_final(&text);
        }
        self.last_partial.clear();
    }
}

/// Modèle de transcription chargé, gardé en mémoire entre deux sessions.
#[derive(Default)]
struct TranscriptionState {
    loaded: Mutex<Option<Arc<LoadedRecognizer>>>,
}

/// Nombre de threads CPU donnés au modèle (2 à 8).
fn recognizer_threads() -> i32 {
    thread::available_parallelism()
        .map(|count| (count.get() as i32).clamp(2, 8))
        .unwrap_or(2)
}

/// Événement d'installation / désinstallation du paquet CUDA optionnel.
const CUDA_INSTALL_EVENT: &str = "cuda-install";
/// Fournisseur CUDA d'ONNX Runtime, chargé seulement si le paquet CUDA est installé.
const CUDA_PROVIDER_DLL: &str = "onnxruntime_providers_cuda.dll";
/// DLL du runtime CUDA 12 et de cuDNN 9 nécessaires au fournisseur CUDA
/// d'ONNX Runtime (téléchargées par le paquet CUDA optionnel).
const CUDA_RUNTIME_DLLS: &[&str] = &[
    "cudart64_12.dll",
    "cublas64_12.dll",
    "cublasLt64_12.dll",
    "curand64_10.dll",
    "cufft64_11.dll",
    "cudnn64_9.dll",
    "cudnn_ops64_9.dll",
    "cudnn_graph64_9.dll",
    "cudnn_heuristic64_9.dll",
    "cudnn_adv64_9.dll",
    "cudnn_engines_precompiled64_9.dll",
    "cudnn_engines_runtime_compiled64_9.dll",
];

/// Sources du paquet CUDA optionnel (mêmes versions que scripts/setup-runtime.mjs).
const CUDA_SHERPA_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-win-x64-cuda.tar.bz2";
const CUDA_LLAMA_BIN_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13394/llama-b13394-bin-win-cuda-12.4-x64.zip";
const CUDA_LLAMA_RUNTIME_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13394/cudart-llama-bin-win-cuda-12.4-x64.zip";
/// Roues PyPI (Windows x64) du runtime NVIDIA : nom du paquet et version majeure.
const CUDA_NVIDIA_PACKAGES: &[(&str, u64)] = &[
    ("nvidia-cuda-runtime-cu12", 12),
    ("nvidia-cublas-cu12", 12),
    ("nvidia-cufft-cu12", 11),
    ("nvidia-curand-cu12", 10),
    ("nvidia-cudnn-cu12", 9),
    ("nvidia-cuda-nvrtc-cu12", 12),
    ("nvidia-nvjitlink-cu12", 12),
];

/// État du fournisseur GPU (CUDA), affiché dans Options et dans l'assistant.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CudaStatus {
    /// Le build lié contient le socle CUDA d'ONNX Runtime.
    supported: bool,
    /// Le paquet CUDA optionnel est installé (fournisseur + runtime + llama.cpp CUDA).
    installed: bool,
    /// Le GPU peut être utilisé (paquet installé et pilote NVIDIA présent).
    ready: bool,
    /// Le pilote NVIDIA est présent.
    driver_found: bool,
    /// Éléments manquants quand `ready` est faux.
    missing: Vec<String>,
    /// Message prêt à afficher quand `ready` est faux.
    message: Option<String>,
}

#[derive(Default)]
struct CudaState {
    installing: Mutex<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CudaInstallEvent {
    /// « downloading », « extracting », « done » ou « error ».
    phase: &'static str,
    /// Étape en cours (paquet ou archive téléchargé).
    step: Option<String>,
    received: u64,
    total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

fn emit_cuda_event(
    app: &AppHandle,
    phase: &'static str,
    step: Option<&str>,
    received: u64,
    total: Option<u64>,
    message: Option<String>,
) {
    let _ = app.emit(
        CUDA_INSTALL_EVENT,
        CudaInstallEvent {
            phase,
            step: step.map(str::to_string),
            received,
            total,
            message,
        },
    );
}

/// Dossier de l'exécutable (là où Windows charge onnxruntime.dll et ses fournisseurs).
fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

/// Dossiers où Windows cherche une DLL : dossier de l'exécutable puis PATH.
fn dll_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = exe_dir() {
        dirs.push(dir);
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs
}

fn dll_present(name: &str, dirs: &[PathBuf]) -> bool {
    dirs.iter().any(|dir| dir.join(name).is_file())
}

/// Le pilote NVIDIA expose `nvcuda.dll` dans System32.
fn nvidia_driver_present() -> bool {
    #[cfg(windows)]
    {
        std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .map(|root| root.join("System32").join("nvcuda.dll").is_file())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Dossier du paquet CUDA optionnel : `<app data>/cuda`.
fn cuda_root(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Cannot find the app data folder: {err}"))?;
    Ok(data_dir.join("cuda"))
}

/// Dossier de `llama-server` CUDA (téléchargé dans les données de l'application).
fn cuda_llama_cuda_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(cuda_root(app)?.join("llama-cpp").join("cuda"))
}

fn llama_exe_name() -> &'static str {
    if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

/// Vrai si le paquet CUDA optionnel est complet (marqueur + DLL + llama.cpp CUDA).
fn cuda_installed(app: &AppHandle) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let Some(exe) = exe_dir() else {
        return false;
    };
    let Ok(root) = cuda_root(app) else {
        return false;
    };
    if !root.join("installed").is_file() {
        return false;
    }
    if !exe.join(CUDA_PROVIDER_DLL).is_file() {
        return false;
    }
    if CUDA_RUNTIME_DLLS
        .iter()
        .any(|dll| !exe.join(dll).is_file())
    {
        return false;
    }
    cuda_llama_cuda_dir(app)
        .map(|dir| dir.join(llama_exe_name()).is_file() && dir.join("ggml-cuda.dll").is_file())
        .unwrap_or(false)
}

/// Vérifie que le build contient le socle CUDA, que le paquet CUDA optionnel
/// est installé et que le pilote NVIDIA est présent. Sans cela, ONNX Runtime
/// retomberait silencieusement sur le CPU.
fn cuda_availability(app: &AppHandle) -> CudaStatus {
    let driver_found = nvidia_driver_present();
    if !cfg!(windows) {
        return CudaStatus {
            supported: false,
            installed: false,
            ready: false,
            driver_found,
            missing: vec!["Windows required for CUDA".to_string()],
            message: Some("GPU (CUDA) is only available on Windows.".to_string()),
        };
    }
    let core_present = exe_dir()
        .map(|dir| {
            dir.join("onnxruntime.dll").is_file()
                && dir.join("sherpa-onnx-c-api.dll").is_file()
        })
        .unwrap_or(false);
    if !core_present {
        return CudaStatus {
            supported: false,
            installed: false,
            ready: false,
            driver_found,
            missing: Vec::new(),
            message: Some("This Brume build has no CUDA support.".to_string()),
        };
    }

    let installed = cuda_installed(app);
    if !installed {
        let mut missing = vec![CUDA_PROVIDER_DLL.to_string()];
        if !driver_found {
            missing.push("NVIDIA driver".to_string());
        }
        return CudaStatus {
            supported: true,
            installed: false,
            ready: false,
            driver_found,
            missing,
            message: Some(
                "CUDA is not installed. Install the CUDA version to use the graphics card."
                    .to_string(),
            ),
        };
    }
    if !driver_found {
        return CudaStatus {
            supported: true,
            installed: true,
            ready: false,
            driver_found,
            missing: vec!["NVIDIA driver".to_string()],
            message: Some(
                "No NVIDIA driver found. Install the NVIDIA driver to use the graphics card."
                    .to_string(),
            ),
        };
    }
    CudaStatus {
        supported: true,
        installed: true,
        ready: true,
        driver_found,
        missing: Vec::new(),
        message: None,
    }
}

/// Commande Tauri : état de GPU (CUDA) pour le panneau Options et l'assistant.
#[tauri::command]
fn cuda_status(app: AppHandle) -> CudaStatus {
    cuda_availability(&app)
}

/// Télécharge un fichier du paquet CUDA avec progression.
fn download_cuda_file(
    app: &AppHandle,
    step: &str,
    url: &str,
    dest: &Path,
) -> Result<(), String> {
    emit_cuda_event(app, "downloading", Some(step), 0, None, None);
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(30))
        .timeout_read(Duration::from_secs(120))
        .build();
    let response = agent
        .get(url)
        .call()
        .map_err(|err| format!("Download failed: {err}"))?;
    let total = response
        .header("Content-Length")
        .and_then(|value| value.parse::<u64>().ok());
    let mut reader = response.into_reader();
    let mut file = fs::File::create(dest)
        .map_err(|err| format!("Cannot create the download file: {err}"))?;
    let mut buffer = vec![0u8; 256 * 1024];
    let mut received: u64 = 0;
    let mut last_emit = Instant::now();
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|err| format!("Download interrupted: {err}"))?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])
            .map_err(|err| format!("Cannot write the download file: {err}"))?;
        received += read as u64;
        if last_emit.elapsed() >= Duration::from_millis(250) {
            emit_cuda_event(app, "downloading", Some(step), received, total, None);
            last_emit = Instant::now();
        }
    }
    file.flush()
        .map_err(|err| format!("Cannot write the download file: {err}"))?;
    emit_cuda_event(app, "downloading", Some(step), received, total, None);
    Ok(())
}

fn version_parts(version: &str) -> Vec<u64> {
    version
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

fn version_greater(a: &[u64], b: &[u64]) -> bool {
    for index in 0..a.len().max(b.len()) {
        let left = a.get(index).copied().unwrap_or(0);
        let right = b.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

/// Dernière roue Windows x64 d'un paquet NVIDIA sur PyPI.
fn resolve_nvidia_wheel(name: &str, major: u64) -> Result<(String, String), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(30))
        .timeout_read(Duration::from_secs(60))
        .build();
    let url = format!("https://pypi.org/pypi/{name}/json");
    let body = agent
        .get(&url)
        .call()
        .map_err(|err| format!("Cannot read the {name} package list: {err}"))?
        .into_string()
        .map_err(|err| format!("Cannot read the {name} package list: {err}"))?;
    let json: serde_json::Value = serde_json::from_str(&body)
        .map_err(|err| format!("Cannot read the {name} package list: {err}"))?;
    let releases = json
        .get("releases")
        .and_then(|value| value.as_object())
        .ok_or_else(|| format!("No package list found for {name}"))?;
    let mut best: Option<(Vec<u64>, String, String)> = None;
    for (version, files) in releases {
        // Ignore les versions préliminaires (rc, a, b) pour rester stable.
        if version.chars().any(|c| c.is_ascii_alphabetic()) {
            continue;
        }
        let parts = version_parts(version);
        if parts.first().copied() != Some(major) {
            continue;
        }
        let Some(array) = files.as_array() else {
            continue;
        };
        for file in array {
            if file
                .get("yanked")
                .and_then(|value| value.as_bool())
                .unwrap_or(false)
            {
                continue;
            }
            let filename = file
                .get("filename")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            if !filename.ends_with("-win_amd64.whl") {
                continue;
            }
            let Some(file_url) = file.get("url").and_then(|value| value.as_str()) else {
                continue;
            };
            let better = match &best {
                None => true,
                Some((best_parts, _, _)) => version_greater(&parts, best_parts),
            };
            if better {
                best = Some((
                    parts.clone(),
                    filename.to_string(),
                    file_url.to_string(),
                ));
            }
        }
    }
    let Some((_, filename, file_url)) = best else {
        return Err(format!("No Windows x64 package found for {name}"));
    };
    Ok((filename, file_url))
}

/// Extrait uniquement `onnxruntime_providers_cuda.dll` de l'archive sherpa-onnx CUDA.
fn extract_cuda_provider(
    app: &AppHandle,
    archive_path: &Path,
    dest_dir: &Path,
) -> Result<(), String> {
    emit_cuda_event(
        app,
        "extracting",
        Some("sherpa-onnx CUDA"),
        0,
        None,
        None,
    );
    fs::create_dir_all(dest_dir)
        .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;
    let file = fs::File::open(archive_path)
        .map_err(|err| format!("Cannot open the archive: {err}"))?;
    let decoder = bzip2::read::BzDecoder::new(file);
    let mut archive = tar::Archive::new(decoder);
    let entries = archive
        .entries()
        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
    let mut found = false;
    for entry in entries {
        let mut entry = entry.map_err(|err| format!("Cannot extract the archive: {err}"))?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry
            .path()
            .map_err(|err| format!("Cannot extract the archive: {err}"))?
            .into_owned();
        let is_provider = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(CUDA_PROVIDER_DLL));
        if !is_provider {
            continue;
        }
        let out_path = dest_dir.join(CUDA_PROVIDER_DLL);
        let mut out = fs::File::create(&out_path)
            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
        found = true;
    }
    if !found {
        return Err(format!(
            "The CUDA archive does not contain {CUDA_PROVIDER_DLL}."
        ));
    }
    Ok(())
}

/// Extrait toutes les DLL d'une roue PyPI (archive zip) dans `dest_dir`.
fn extract_wheel_dlls(
    app: &AppHandle,
    step: &str,
    archive_path: &Path,
    dest_dir: &Path,
) -> Result<(), String> {
    emit_cuda_event(app, "extracting", Some(step), 0, None, None);
    fs::create_dir_all(dest_dir)
        .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;
    let file = fs::File::open(archive_path)
        .map_err(|err| format!("Cannot open the archive: {err}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|err| format!("Cannot read the archive: {err}"))?;
    let mut count = 0usize;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|err| format!("Cannot read the archive: {err}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        let Some(name) = enclosed
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        if !name.to_ascii_lowercase().ends_with(".dll") {
            continue;
        }
        let out_path = dest_dir.join(&name);
        let mut out = fs::File::create(&out_path)
            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
        count += 1;
    }
    if count == 0 {
        return Err(format!("No DLLs found in the {step} archive."));
    }
    Ok(())
}

/// Extrait tous les fichiers d'une archive zip (llama.cpp CUDA) à plat.
fn extract_zip_flat(
    app: &AppHandle,
    step: &str,
    archive_path: &Path,
    dest_dir: &Path,
) -> Result<(), String> {
    emit_cuda_event(app, "extracting", Some(step), 0, None, None);
    fs::create_dir_all(dest_dir)
        .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;
    let file = fs::File::open(archive_path)
        .map_err(|err| format!("Cannot open the archive: {err}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|err| format!("Cannot read the archive: {err}"))?;
    let mut count = 0usize;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|err| format!("Cannot read the archive: {err}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        let Some(name) = enclosed
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        let out_path = dest_dir.join(&name);
        let mut out = fs::File::create(&out_path)
            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
        count += 1;
    }
    if count == 0 {
        return Err(format!("No files found in the {step} archive."));
    }
    Ok(())
}

/// Télécharge et installe le paquet CUDA optionnel : fournisseur CUDA d'ONNX
/// Runtime et runtime NVIDIA à côté de l'exécutable, `llama-server` CUDA dans
/// les données de l'application. Le marqueur `installed` n'est écrit qu'à la fin.
fn install_cuda_blocking(app: &AppHandle) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("CUDA is only available on Windows.".to_string());
    }
    let status = cuda_availability(app);
    if !status.supported {
        return Err(status
            .message
            .unwrap_or_else(|| "This Brume build has no CUDA support.".to_string()));
    }
    let root = cuda_root(app)?;
    let exe = exe_dir().ok_or_else(|| "Cannot find the Brume program folder.".to_string())?;
    fs::create_dir_all(&root)
        .map_err(|err| format!("Cannot create the CUDA folder: {err}"))?;
    let tmp = root.join("tmp-install");
    let stage = root.join("stage");
    let _ = fs::remove_dir_all(&tmp);
    let _ = fs::remove_dir_all(&stage);
    let dll_stage = stage.join("dlls");
    let llama_stage = stage.join("llama");
    fs::create_dir_all(&dll_stage)
        .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;
    fs::create_dir_all(&tmp)
        .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;
    fs::create_dir_all(&llama_stage)
        .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;

    let result = (|| -> Result<(), String> {
        // 1. Fournisseur CUDA d'ONNX Runtime.
        let sherpa_archive = tmp.join("sherpa-onnx-cuda.tar.bz2");
        download_cuda_file(
            app,
            "sherpa-onnx CUDA",
            CUDA_SHERPA_URL,
            &sherpa_archive,
        )?;
        extract_cuda_provider(app, &sherpa_archive, &dll_stage)?;
        let _ = fs::remove_file(&sherpa_archive);

        // 2. Runtime NVIDIA (roues PyPI).
        for &(name, major) in CUDA_NVIDIA_PACKAGES {
            let (filename, url) = resolve_nvidia_wheel(name, major)?;
            let wheel_path = tmp.join(&filename);
            download_cuda_file(app, name, &url, &wheel_path)?;
            extract_wheel_dlls(app, name, &wheel_path, &dll_stage)?;
            let _ = fs::remove_file(&wheel_path);
        }

        // 3. llama.cpp CUDA et son runtime CUDA.
        for (label, url, file_name) in [
            ("llama.cpp CUDA", CUDA_LLAMA_BIN_URL, "llama-cuda.zip"),
            (
                "CUDA runtime (llama.cpp)",
                CUDA_LLAMA_RUNTIME_URL,
                "llama-cudart.zip",
            ),
        ] {
            let zip_path = tmp.join(file_name);
            download_cuda_file(app, label, url, &zip_path)?;
            extract_zip_flat(app, label, &zip_path, &llama_stage)?;
            let _ = fs::remove_file(&zip_path);
        }

        // 4. Vérifie que tout est présent avant de copier.
        if !dll_stage.join(CUDA_PROVIDER_DLL).is_file() {
            return Err(format!("The CUDA package is missing {CUDA_PROVIDER_DLL}."));
        }
        for &dll in CUDA_RUNTIME_DLLS {
            if !dll_stage.join(dll).is_file() {
                return Err(format!("The CUDA package is missing {dll}."));
            }
        }
        if !llama_stage.join(llama_exe_name()).is_file()
            || !llama_stage.join("ggml-cuda.dll").is_file()
        {
            return Err("The CUDA package is missing the translation engine.".to_string());
        }

        // 5. Copie les DLL à côté de onnxruntime.dll (là où ONNX Runtime
        //    cherche son fournisseur).
        let mut manifest: Vec<String> = Vec::new();
        let entries = fs::read_dir(&dll_stage)
            .map_err(|err| format!("Cannot read the temporary folder: {err}"))?;
        for entry in entries {
            let entry = entry.map_err(|err| format!("Cannot read the temporary folder: {err}"))?;
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if name.contains('/') || name.contains('\\') || name.contains("..") {
                continue;
            }
            let dest = exe.join(&name);
            let _ = fs::remove_file(&dest);
            fs::copy(&path, &dest).map_err(|err| format!("Cannot install {name}: {err}"))?;
            manifest.push(name);
        }

        // 6. Déplace llama.cpp CUDA dans les données de l'application.
        let llama_target = cuda_llama_cuda_dir(app)?;
        if let Some(parent) = llama_target.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("Cannot create the CUDA folder: {err}"))?;
        }
        if llama_target.exists() {
            fs::remove_dir_all(&llama_target)
                .map_err(|err| format!("Cannot replace the CUDA engine: {err}"))?;
        }
        fs::rename(&llama_stage, &llama_target)
            .map_err(|err| format!("Cannot move the CUDA engine: {err}"))?;

        // 7. Marqueur d'installation complète.
        fs::write(root.join("installed-files.txt"), manifest.join("\n"))
            .map_err(|err| format!("Cannot save the CUDA file list: {err}"))?;
        fs::write(root.join("installed"), "1")
            .map_err(|err| format!("Cannot save the CUDA marker: {err}"))?;
        Ok(())
    })();

    let _ = fs::remove_dir_all(&tmp);
    let _ = fs::remove_dir_all(&stage);
    if result.is_err() {
        let _ = fs::remove_file(root.join("installed"));
    }
    result
}

/// Retire le paquet CUDA optionnel : marqueur, DLL copiées près de
/// l'exécutable et `llama-server` CUDA. Les fichiers encore verrouillés par le
/// processus sont supprimés au prochain démarrage (`pending-remove.txt`).
fn remove_cuda_blocking(app: &AppHandle) -> Result<(), String> {
    let root = cuda_root(app)?;
    let _ = fs::remove_file(root.join("installed"));
    let mut names: HashSet<String> = HashSet::new();
    names.insert(CUDA_PROVIDER_DLL.to_string());
    for &dll in CUDA_RUNTIME_DLLS {
        names.insert(dll.to_string());
    }
    if let Ok(content) = fs::read_to_string(root.join("installed-files.txt")) {
        for line in content.lines() {
            let name = line.trim();
            if !name.is_empty() {
                names.insert(name.to_string());
            }
        }
    }
    let mut leftovers: Vec<String> = Vec::new();
    if let Some(exe) = exe_dir() {
        for name in &names {
            if name.contains('/') || name.contains('\\') || name.contains("..") {
                continue;
            }
            let path = exe.join(name);
            if path.is_file() && fs::remove_file(&path).is_err() {
                leftovers.push(name.clone());
            }
        }
    }
    if let Ok(llama_target) = cuda_llama_cuda_dir(app) {
        if llama_target.exists() {
            let _ = fs::remove_dir_all(&llama_target);
        }
        if let Some(parent) = llama_target.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }
    let _ = fs::remove_dir_all(root.join("tmp-install"));
    let _ = fs::remove_dir_all(root.join("stage"));
    let _ = fs::remove_file(root.join("installed-files.txt"));
    let pending = root.join("pending-remove.txt");
    if leftovers.is_empty() {
        let _ = fs::remove_file(&pending);
    } else {
        fs::write(&pending, leftovers.join("\n"))
            .map_err(|err| format!("Cannot save the CUDA cleanup list: {err}"))?;
    }
    Ok(())
}

/// Au démarrage : nettoie les restes d'une installation interrompue et les
/// fichiers CUDA qui n'avaient pas pu être supprimés (DLL encore chargée).
fn cuda_startup_cleanup(app: &AppHandle) {
    let Ok(root) = cuda_root(app) else {
        return;
    };
    let _ = fs::remove_dir_all(root.join("tmp-install"));
    let _ = fs::remove_dir_all(root.join("stage"));
    let pending = root.join("pending-remove.txt");
    if !pending.is_file() {
        return;
    }
    if let Ok(content) = fs::read_to_string(&pending) {
        if let Some(exe) = exe_dir() {
            for line in content.lines() {
                let name = line.trim();
                if name.is_empty()
                    || name.contains('/')
                    || name.contains('\\')
                    || name.contains("..")
                {
                    continue;
                }
                let _ = fs::remove_file(exe.join(name));
            }
        }
    }
    let _ = fs::remove_file(&pending);
}

/// Commande Tauri : télécharge et installe le paquet CUDA en arrière-plan.
#[tauri::command]
fn install_cuda(app: AppHandle, state: State<'_, CudaState>) -> Result<(), String> {
    let status = cuda_availability(&app);
    if !status.supported {
        return Err(status
            .message
            .unwrap_or_else(|| "CUDA is not supported on this PC.".to_string()));
    }
    if status.installed {
        emit_cuda_event(&app, "done", None, 0, None, None);
        return Ok(());
    }
    {
        let mut installing = state
            .installing
            .lock()
            .map_err(|_| "CUDA state is locked".to_string())?;
        if *installing {
            return Ok(());
        }
        *installing = true;
    }

    let app_for_thread = app.clone();
    thread::spawn(move || {
        let result = install_cuda_blocking(&app_for_thread);
        let state = app_for_thread.state::<CudaState>();
        if let Ok(mut installing) = state.installing.lock() {
            *installing = false;
        }
        match result {
            Ok(()) => emit_cuda_event(&app_for_thread, "done", None, 0, None, None),
            Err(message) => emit_cuda_event(
                &app_for_thread,
                "error",
                None,
                0,
                None,
                Some(message),
            ),
        }
    });
    Ok(())
}

/// Commande Tauri : désinstalle le paquet CUDA et revient à la version CPU seule.
#[tauri::command]
fn remove_cuda(
    app: AppHandle,
    state: State<'_, CudaState>,
    transcription: State<'_, TranscriptionState>,
    translation: State<'_, TranslationState>,
) -> Result<(), String> {
    {
        let installing = state
            .installing
            .lock()
            .map_err(|_| "CUDA state is locked".to_string())?;
        if *installing {
            return Err("CUDA is still installing.".to_string());
        }
    }
    // Arrête les moteurs qui utilisent le GPU avant de retirer les DLL.
    let stopped = translation
        .server
        .lock()
        .ok()
        .and_then(|mut server| server.take());
    if let Some(server) = stopped {
        emit_model_load(
            &app,
            "translation",
            "unloaded",
            &server.model_id,
            &server.device,
            None,
        );
    }
    let removed = transcription
        .loaded
        .lock()
        .ok()
        .and_then(|mut loaded| loaded.take());
    if let Some(removed) = removed {
        let device = if removed.provider == "cuda" { "gpu" } else { "cpu" };
        emit_model_load(&app, "stt", "unloaded", &removed.model_id, device, None);
    }
    remove_cuda_blocking(&app)
}

/// Matériel du PC, détecté automatiquement pour l'assistant de premier démarrage.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HardwareInfo {
    /// Nom commercial du processeur.
    cpu_name: String,
    /// Nombre de processeurs logiques.
    cpu_cores: usize,
    /// RAM totale installée, en Go (0 si inconnue).
    ram_gb: u32,
    /// Nom de la carte graphique NVIDIA, si elle est détectée.
    gpu_name: Option<String>,
    /// Mémoire vidéo totale de la carte NVIDIA, en Go (0 si inconnue).
    vram_gb: u32,
    /// Classe du processeur : « low », « medium » ou « high ».
    cpu_tier: &'static str,
}

/// Nom du processeur, lu dans le registre Windows.
#[cfg(windows)]
fn detect_cpu_name() -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let read = || -> std::io::Result<String> {
        let key = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0")?;
        let name: String = key.get_value("ProcessorNameString")?;
        Ok(name.trim().to_string())
    };
    read().unwrap_or_default()
}

#[cfg(not(windows))]
fn detect_cpu_name() -> String {
    std::env::var("PROCESSOR_IDENTIFIER").unwrap_or_default()
}

/// RAM totale installée, via l'API Windows.
#[cfg(windows)]
fn detect_ram_gb() -> u32 {
    use windows_sys::Win32::System::SystemInformation::{
        GlobalMemoryStatusEx, MEMORYSTATUSEX,
    };

    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if ok == 0 {
        return 0;
    }
    let gb = status.ullTotalPhys as f64 / (1024.0 * 1024.0 * 1024.0);
    gb.round().max(1.0) as u32
}

#[cfg(not(windows))]
fn detect_ram_gb() -> u32 {
    0
}

#[cfg(windows)]
fn run_nvidia_smi(program: &OsStr) -> Option<String> {
    let mut command = Command::new(program);
    command
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    // Évite d'ouvrir une fenêtre de console.
    command.creation_flags(0x0800_0000);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Carte graphique NVIDIA et sa mémoire vidéo, lues par `nvidia-smi`.
#[cfg(windows)]
fn detect_nvidia_gpu() -> (Option<String>, u32) {
    let mut output = run_nvidia_smi(OsStr::new("nvidia-smi"));
    if output.is_none() {
        if let Some(root) = std::env::var_os("SystemRoot") {
            let path = PathBuf::from(root)
                .join("System32")
                .join("nvidia-smi.exe");
            output = run_nvidia_smi(path.as_os_str());
        }
    }
    let Some(text) = output else {
        return (None, 0);
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some((name, memory)) = line.rsplit_once(',') else {
            continue;
        };
        let Ok(megabytes) = memory.trim().parse::<f64>() else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() || megabytes <= 0.0 {
            continue;
        }
        let gb = (megabytes / 1024.0).round().max(1.0) as u32;
        return (Some(name.to_string()), gb);
    }
    (None, 0)
}

#[cfg(not(windows))]
fn detect_nvidia_gpu() -> (Option<String>, u32) {
    (None, 0)
}

/// Classe le processeur (entrée de gamme, milieu, haut de gamme) d'après son
/// nom et son nombre de processeurs logiques.
fn detect_cpu_tier(name: &str, cores: usize) -> &'static str {
    let lower = name.to_ascii_lowercase();
    const LOW_END: [&str; 6] = [
        "celeron",
        "pentium",
        "athlon",
        "core i3",
        "i3-",
        "ryzen 3",
    ];
    const HIGH_END: [&str; 9] = [
        "core i7",
        "i7-",
        "core i9",
        "i9-",
        "ryzen 7",
        "ryzen 9",
        "threadripper",
        "core ultra 7",
        "core ultra 9",
    ];
    if LOW_END.iter().any(|marker| lower.contains(marker)) {
        return "low";
    }
    if cores <= 4 {
        return "low";
    }
    if HIGH_END.iter().any(|marker| lower.contains(marker)) && cores >= 8 {
        return "high";
    }
    if cores >= 16 {
        return "high";
    }
    "medium"
}

fn detect_hardware() -> HardwareInfo {
    let cpu_name = detect_cpu_name();
    let cpu_cores = thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(1);
    let ram_gb = detect_ram_gb();
    let (gpu_name, vram_gb) = detect_nvidia_gpu();
    let cpu_tier = detect_cpu_tier(&cpu_name, cpu_cores);
    HardwareInfo {
        cpu_name,
        cpu_cores,
        ram_gb,
        gpu_name,
        vram_gb,
        cpu_tier,
    }
}

/// Commande Tauri : matériel du PC pour l'assistant de premier démarrage.
/// Le résultat est mis en cache (une seule détection par lancement).
#[tauri::command]
async fn hardware_info() -> HardwareInfo {
    static HARDWARE: std::sync::OnceLock<HardwareInfo> = std::sync::OnceLock::new();
    HARDWARE.get_or_init(detect_hardware).clone()
}

/// Événement de chargement d'un modèle (transcription ou traduction).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelLoadEvent {
    /// « stt » ou « translation ».
    kind: &'static str,
    /// « loading », « loaded », « unloaded » ou « error ».
    phase: &'static str,
    model_id: String,
    device: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

fn emit_model_load(
    app: &AppHandle,
    kind: &'static str,
    phase: &'static str,
    model_id: &str,
    device: &str,
    message: Option<String>,
) {
    let _ = app.emit(
        MODEL_LOAD_EVENT,
        ModelLoadEvent {
            kind,
            phase,
            model_id: model_id.to_string(),
            device: device.to_string(),
            message,
        },
    );
}

fn stt_load_error_message(provider: &str) -> String {
    if provider == "cuda" {
        "Cannot load the speech-to-text model on GPU (CUDA). See the terminal for the ONNX Runtime message, or select CPU in Options.".to_string()
    } else {
        "Cannot load the speech-to-text model.".to_string()
    }
}

/// Charge le modèle de transcription (ou réutilise celui déjà en mémoire).
/// Le mode « gpu » demande le fournisseur CUDA ; s'il n'est pas disponible,
/// une erreur explicite est renvoyée au lieu de retomber sur le processeur.
fn get_recognizer(
    app: &AppHandle,
    model_id: &str,
    device: &str,
    language: Option<&str>,
) -> Result<Arc<LoadedRecognizer>, String> {
    let model = find_downloadable_model(model_id)?;
    let kind = stt_kind(model_id)
        .ok_or_else(|| "This model is not a speech-to-text model.".to_string())?;
    let root = models_root(app)?;
    let dir = root.join(model.dir_name);
    if !model_files_present(&dir, model) {
        return Err("The model is not installed. Install it from the library first.".to_string());
    }

    let provider = match device {
        "gpu" | "cuda" => {
            let status = cuda_availability(app);
            if !status.ready {
                let message = status
                    .message
                    .unwrap_or_else(|| "GPU (CUDA) is not available.".to_string());
                emit_model_load(app, "stt", "error", model_id, "gpu", Some(message.clone()));
                return Err(message);
            }
            "cuda"
        }
        _ => "cpu",
    };
    let device_name = if provider == "cuda" { "gpu" } else { "cpu" };
    let language_key = recognizer_language_key(kind, language);

    let state = app.state::<TranscriptionState>();
    let mut loaded = state
        .loaded
        .lock()
        .map_err(|_| "Transcription state is locked".to_string())?;
    if let Some(current) = loaded.as_ref() {
        if current.model_id == model_id
            && current.provider == provider
            && current.language_key == language_key
        {
            return Ok(Arc::clone(current));
        }
    }

    // Libère l'ancien modèle avant de charger le nouveau (RAM ou VRAM).
    *loaded = None;
    emit_model_load(app, "stt", "loading", model_id, device_name, None);

    let engine = if kind.is_online() {
        match create_online_recognizer(kind, &dir, provider) {
            Some(recognizer) => RecognizerEngine::Online(Arc::new(Mutex::new(recognizer))),
            None => {
                let message = stt_load_error_message(provider);
                emit_model_load(app, "stt", "error", model_id, device_name, Some(message.clone()));
                return Err(message);
            }
        }
    } else {
        match create_offline_recognizer(kind, model_id, &dir, provider, language) {
            Some(recognizer) => RecognizerEngine::Offline(Arc::new(Mutex::new(recognizer))),
            None => {
                let message = stt_load_error_message(provider);
                emit_model_load(app, "stt", "error", model_id, device_name, Some(message.clone()));
                return Err(message);
            }
        }
    };
    eprintln!("[brume] speech-to-text model loaded on {provider}");
    let shared = Arc::new(LoadedRecognizer {
        model_id: model_id.to_string(),
        provider: provider.to_string(),
        language_key,
        kind,
        engine,
    });
    *loaded = Some(Arc::clone(&shared));
    emit_model_load(app, "stt", "loaded", model_id, device_name, None);
    Ok(shared)
}

/// Charge le modèle de transcription en mémoire pour le périphérique choisi,
/// sans ouvrir le micro ni le casque. Renvoie quand le modèle est prêt.
#[tauri::command(async)]
fn preload_transcription(
    app: AppHandle,
    model_id: String,
    device: String,
    language: Option<String>,
) -> Result<(), String> {
    get_recognizer(&app, &model_id, &device, language.as_deref())?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadedModelInfo {
    kind: &'static str,
    model_id: String,
    device: String,
}

/// Modèles actuellement chargés en mémoire (transcription et traduction).
#[tauri::command(async)]
fn model_load_status(
    transcription: State<'_, TranscriptionState>,
    translation: State<'_, TranslationState>,
) -> Vec<LoadedModelInfo> {
    let mut loaded = Vec::new();
    if let Ok(guard) = transcription.loaded.try_lock() {
        if let Some(current) = guard.as_ref() {
            loaded.push(LoadedModelInfo {
                kind: "stt",
                model_id: current.model_id.clone(),
                device: if current.provider == "cuda" { "gpu" } else { "cpu" }.to_string(),
            });
        }
    }
    if let Ok(guard) = translation.server.try_lock() {
        if let Some(server) = guard.as_ref() {
            loaded.push(LoadedModelInfo {
                kind: "translation",
                model_id: server.model_id.clone(),
                device: server.device.clone(),
            });
        }
    }
    loaded
}

/// Décharge le modèle de transcription de la mémoire (choix « None »).
#[tauri::command(async)]
fn unload_transcription(
    app: AppHandle,
    transcription: State<'_, TranscriptionState>,
) -> Result<(), String> {
    let removed = {
        let mut loaded = transcription
            .loaded
            .lock()
            .map_err(|_| "Transcription state is locked".to_string())?;
        loaded.take()
    };
    if let Some(removed) = removed {
        let device = if removed.provider == "cuda" { "gpu" } else { "cpu" };
        emit_model_load(&app, "stt", "unloaded", &removed.model_id, device, None);
    }
    Ok(())
}

/// Décode un segment de parole (16 kHz mono) et renvoie le texte reconnu.
fn decode_utterance(
    loaded: &LoadedRecognizer,
    samples: &[f32],
    language: Option<&str>,
) -> Option<String> {
    if samples.is_empty() {
        return None;
    }
    let recognizer = match &loaded.engine {
        RecognizerEngine::Offline(recognizer) => recognizer,
        RecognizerEngine::Online(_) => return None,
    };
    let recognizer = recognizer.lock().ok()?;
    let stream = recognizer.create_stream();
    match loaded.kind {
        SttKind::Cohere => stream.set_option("language", cohere_language(language)),
        SttKind::Whisper
            if !matches!(
                loaded.model_id.as_str(),
                "whisper-tiny-en" | "whisper-small-en" | "whisper-distil-large-v3"
            ) =>
        {
            if let Some(lang) = whisper_language(language) {
                stream.set_option("language", lang);
            }
        }
        _ => {}
    }
    stream.accept_waveform(TRANSCRIPTION_SAMPLE_RATE, samples);
    recognizer.decode(&stream);
    let text = stream.get_result()?.text.trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Ouvre la capture (micro ou casque), transcrit chaque phrase et envoie les
/// événements `transcription` au front.
fn run_capture(
    app: &AppHandle,
    source: CaptureSource,
    stop_rx: &Receiver<()>,
    device_id: Option<String>,
    model_id: &str,
    device: &str,
    language: Option<String>,
    noise_filter: Option<String>,
    noise_threshold_db: Option<f32>,
    level: Arc<AtomicU32>,
) -> Result<(), String> {
    // 1. Charger le modèle avant d'ouvrir l'audio.
    let loaded = get_recognizer(app, model_id, device, language.as_deref())?;
    let tuning = speech_tuning(noise_filter.as_deref(), noise_threshold_db);

    // 2. Ouvrir le périphérique.
    //    Micro : entrée classique. Casque : sortie du système (loopback WASAPI
    //    sous Windows ; cpal bascule tout seul en capture de ce qui est joué).
    let host = cpal::default_host();
    let (audio_device, supported) = match source {
        CaptureSource::Mic => {
            let audio_device = pick_input(&host, device_id.as_deref())?;
            let supported = audio_device
                .default_input_config()
                .map_err(|err| format!("Cannot read microphone format: {err}"))?;
            (audio_device, supported)
        }
        CaptureSource::Headphones => {
            let audio_device = pick_output(&host, device_id.as_deref())?;
            let supported = audio_device
                .default_output_config()
                .map_err(|err| format!("Cannot read headphones format: {err}"))?;
            (audio_device, supported)
        }
    };

    let config = supported.config();
    let channels = (config.channels as usize).max(1);
    let input_rate = config.sample_rate.0 as i32;
    let resampler = if input_rate != TRANSCRIPTION_SAMPLE_RATE {
        Some(
            LinearResampler::create(input_rate, TRANSCRIPTION_SAMPLE_RATE)
                .ok_or_else(|| "Cannot create the audio resampler.".to_string())?,
        )
    } else {
        None
    };

    let (samples_tx, samples_rx) = mpsc::channel::<Vec<f32>>();
    let stream = build_capture_stream_for(
        &audio_device,
        &config,
        supported.sample_format(),
        channels,
        Arc::clone(&level),
        samples_tx,
    )?;
    stream
        .play()
        .map_err(|err| format!("Cannot start audio capture: {err}"))?;

    let mut segmenter = SpeechSegmenter::new(tuning);
    let mut gate = NoiseGate::new(tuning);
    let mut online = match &loaded.engine {
        RecognizerEngine::Online(recognizer) => Some(
            OnlineSession::new(
                Arc::clone(recognizer),
                loaded.kind,
                language.as_deref(),
            )
            .ok_or_else(|| "Cannot start streaming recognition.".to_string())?,
        ),
        RecognizerEngine::Offline(_) => None,
    };
    let mut last_level_at = Instant::now();

    loop {
        match stop_rx.try_recv() {
            Ok(()) | Err(mpsc::TryRecvError::Disconnected) => break,
            Err(mpsc::TryRecvError::Empty) => {}
        }

        match samples_rx.recv_timeout(Duration::from_millis(33)) {
            Ok(samples) => {
                let resampled = match resampler.as_ref() {
                    Some(resampler) => resampler.resample(&samples, false),
                    None => samples,
                };
                if let Some(session) = online.as_mut() {
                    let gated = gate.process(&resampled);
                    if !gated.is_empty() {
                        session.push(
                            &gated,
                            |text| emit_transcription(app, source, text, false),
                            |text| emit_transcription(app, source, text, true),
                        );
                    }
                } else {
                    for utterance in segmenter.push(&resampled) {
                        if let Some(text) =
                            decode_utterance(&loaded, &utterance, language.as_deref())
                        {
                            emit_transcription(app, source, &text, true);
                        }
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }

        if source == CaptureSource::Mic && last_level_at.elapsed() >= LEVEL_INTERVAL {
            let value = f32::from_bits(level.load(Ordering::Relaxed));
            let _ = app.emit(LEVEL_EVENT, value);
            last_level_at = Instant::now();
        }
    }

    if let Some(session) = online.as_mut() {
        session.finish(|text| emit_transcription(app, source, text, true));
    } else if let Some(utterance) = segmenter.finish() {
        if let Some(text) = decode_utterance(&loaded, &utterance, language.as_deref()) {
            emit_transcription(app, source, &text, true);
        }
    }
    drop(stream);
    if source == CaptureSource::Mic {
        let _ = app.emit(LEVEL_EVENT, 0.0f32);
    }
    Ok(())
}

fn stop_capture_inner(
    state: &AudioState,
    source: CaptureSource,
    token: Option<u64>,
) -> Result<(), String> {
    let session = {
        let mut guard = state
            .slot(source)
            .lock()
            .map_err(|_| "Audio state is locked".to_string())?;
        let matches = match (guard.as_ref(), token) {
            (Some(session), Some(token)) => session.token == token,
            (Some(_), None) => true,
            (None, _) => false,
        };
        if matches {
            guard.take()
        } else {
            None
        }
    };

    if let Some(session) = session {
        let _ = session.stop.send(());
        let _ = session.thread.join();
    }
    Ok(())
}

fn start_capture(
    app: AppHandle,
    state: &AudioState,
    source: CaptureSource,
    device_id: Option<String>,
    model_id: String,
    device: String,
    language: Option<String>,
    noise_filter: Option<String>,
    noise_threshold_db: Option<f32>,
) -> Result<u64, String> {
    // Vérifie tout de suite que le modèle est installé (erreur immédiate dans l'interface).
    let model = find_downloadable_model(&model_id)?;
    let root = models_root(&app)?;
    if !model_files_present(&root.join(model.dir_name), model) {
        return Err("The model is not installed. Install it from the library first.".to_string());
    }

    stop_capture_inner(state, source, None)?;

    let token = state.next_token.fetch_add(1, Ordering::Relaxed);
    let level = Arc::new(AtomicU32::new(0));
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let app_for_thread = app.clone();

    // Le flux audio est créé, gardé en vie puis lâché dans ce même thread :
    // aucun type cpal ne traverse de frontière de thread.
    let thread = thread::spawn(move || {
        let result = run_capture(
            &app_for_thread,
            source,
            &stop_rx,
            device_id,
            &model_id,
            &device,
            language,
            noise_filter,
            noise_threshold_db,
            level,
        );
        if let Err(message) = result {
            let _ = app_for_thread.emit(source.error_event(), message);
        }
    });

    let mut guard = state
        .slot(source)
        .lock()
        .map_err(|_| "Audio state is locked".to_string())?;
    *guard = Some(CaptureSession {
        token,
        stop: stop_tx,
        thread,
    });
    Ok(token)
}

/// Écoute le micro choisi : vumètre (événement `mic-level`) et transcription
/// (événements `transcription`).
#[tauri::command]
fn start_mic(
    app: AppHandle,
    state: State<'_, AudioState>,
    device_id: Option<String>,
    model_id: String,
    device: String,
    language: Option<String>,
    noise_filter: Option<String>,
    noise_threshold_db: Option<f32>,
) -> Result<u64, String> {
    start_capture(
        app,
        &state,
        CaptureSource::Mic,
        device_id,
        model_id,
        device,
        language,
        noise_filter,
        noise_threshold_db,
    )
}

/// Arrête la session de micro `token` (sans effet si elle a déjà été remplacée).
#[tauri::command]
fn stop_mic(state: State<'_, AudioState>, token: Option<u64>) -> Result<(), String> {
    stop_capture_inner(&state, CaptureSource::Mic, token)
}

/// Écoute le casque choisi (ce que les autres disent) et transcrit la parole.
#[tauri::command]
fn start_headphones(
    app: AppHandle,
    state: State<'_, AudioState>,
    device_id: Option<String>,
    model_id: String,
    device: String,
    language: Option<String>,
) -> Result<u64, String> {
    start_capture(
        app,
        &state,
        CaptureSource::Headphones,
        device_id,
        model_id,
        device,
        language,
        None,
        None,
    )
}

/// Arrête la session de casque `token` (sans effet si elle a déjà été remplacée).
#[tauri::command]
fn stop_headphones(state: State<'_, AudioState>, token: Option<u64>) -> Result<(), String> {
    stop_capture_inner(&state, CaptureSource::Headphones, token)
}

fn build_output_stream<T>(
    device: &cpal::Device,
    config: &StreamConfig,
) -> Result<Stream, cpal::BuildStreamError>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = (config.channels as usize).max(1);
    let sample_rate = config.sample_rate.0 as f32;
    let mut frame: u64 = 0;

    device.build_output_stream(
        config,
        move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
            for chunk in data.chunks_mut(channels) {
                let t = frame as f32 / sample_rate;
                frame += 1;
                let value = if t < TEST_TONE_SECONDS {
                    let fade = 0.02f32;
                    let env = (t / fade)
                        .min(1.0)
                        .min(((TEST_TONE_SECONDS - t) / fade).max(0.0));
                    (t * TEST_TONE_HZ * std::f32::consts::TAU).sin() * 0.16 * env
                } else {
                    0.0
                };
                let sample = T::from_sample(value);
                for slot in chunk.iter_mut() {
                    *slot = sample;
                }
            }
        },
        |err| eprintln!("[brume] output stream error: {err}"),
        None,
    )
}

fn play_tone_blocking(device_id: Option<String>) {
    let host = cpal::default_host();
    let device = match pick_output(&host, device_id.as_deref()) {
        Ok(device) => device,
        Err(message) => {
            eprintln!("[brume] test tone: {message}");
            return;
        }
    };
    let supported = match device.default_output_config() {
        Ok(config) => config,
        Err(err) => {
            eprintln!("[brume] test tone: cannot read headphones format: {err}");
            return;
        }
    };
    let config = supported.config();

    let result = match supported.sample_format() {
        SampleFormat::F32 => build_output_stream::<f32>(&device, &config),
        SampleFormat::I16 => build_output_stream::<i16>(&device, &config),
        SampleFormat::U16 => build_output_stream::<u16>(&device, &config),
        SampleFormat::I32 => build_output_stream::<i32>(&device, &config),
        SampleFormat::U8 => build_output_stream::<u8>(&device, &config),
        SampleFormat::I8 => build_output_stream::<i8>(&device, &config),
        SampleFormat::F64 => build_output_stream::<f64>(&device, &config),
        other => {
            eprintln!("[brume] test tone: unsupported output sample format: {other:?}");
            return;
        }
    };

    let stream = match result {
        Ok(stream) => stream,
        Err(err) => {
            eprintln!("[brume] test tone: cannot open headphones: {err}");
            return;
        }
    };

    if let Err(err) = stream.play() {
        eprintln!("[brume] test tone: cannot start playback: {err}");
        return;
    }

    thread::sleep(Duration::from_millis(TEST_TONE_DURATION_MS));
    drop(stream);
}

/// Joue une courte tonalité sur le casque choisi (ou la sortie par défaut).
#[tauri::command]
fn play_test_tone(device_id: Option<String>) -> Result<(), String> {
    let _ = thread::spawn(move || play_tone_blocking(device_id));
    Ok(())
}

/// Version de la bibliothèque sherpa-onnx liée au binaire (vérifie l'installation).
#[tauri::command]
fn sherpa_version() -> String {
    sherpa_onnx::version().to_string()
}

/// Fichier d'un dépôt Hugging Face : nom distant et chemin local.
#[derive(Clone, Copy)]
struct HfFile {
    remote: &'static str,
    local: &'static str,
}

const fn hf(remote: &'static str, local: &'static str) -> HfFile {
    HfFile { remote, local }
}

/// Origine des fichiers d'un modèle de la bibliothèque.
#[derive(Clone, Copy)]
enum ModelSource {
    /// Archive `.tar.bz2` contenant un dossier `<dir_name>` à sa racine.
    TarBz2(&'static str),
    /// Archive `.zip` dont le premier dossier est retiré à l'extraction.
    Zip(&'static str),
    /// Fichiers téléchargés séparément depuis un dépôt Hugging Face.
    HuggingFace {
        repo: &'static str,
        files: &'static [HfFile],
    },
    /// Fichier GGUF unique téléchargé directement.
    Gguf(&'static str),
}

/// Modèle téléchargeable depuis la bibliothèque.
struct DownloadableModel {
    id: &'static str,
    source: ModelSource,
    /// Dossier créé dans `<app data>/models` et nom du dossier à la racine de l'archive.
    dir_name: &'static str,
    /// Fichiers présents quand le modèle est installé.
    files: &'static [&'static str],
}

/// Fichiers d'un modèle Vosk (modèle de langue, i-vecteurs, configuration MFCC).
const VOSK_FILES_INT8: &[&str] = &[
    "am/transition_model.mdl",
    "am/final.int8.onnx",
    "conf/mfcc.conf",
    "ivector/final.ie",
    "ivector/final.dubm",
    "ivector/final.mat",
    "ivector/global_cmvn.stats",
];

/// Même liste pour le modèle coréen, livré en FP32 (sans quantification).
const VOSK_FILES_FP32: &[&str] = &[
    "am/transition_model.mdl",
    "am/final.onnx",
    "conf/mfcc.conf",
    "ivector/final.ie",
    "ivector/final.dubm",
    "ivector/final.mat",
    "ivector/global_cmvn.stats",
];

const DOWNLOADABLE_MODELS: &[DownloadableModel] = &[
    DownloadableModel {
        id: "parakeet-tdt-0.6b-v3",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
        ),
        dir_name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
        files: &[
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "joiner.int8.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "hy-mt2-1.8b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/tencent/Hy-MT2-1.8B-GGUF/resolve/main/Hy-MT2-1.8B-Q4_K_M.gguf",
        ),
        dir_name: "hy-mt2-1.8b-q4-k-m",
        files: &["Hy-MT2-1.8B-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "hy-mt3-1.8b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q4_K_M.gguf",
        ),
        dir_name: "hy-mt3-1.8b-q4-k-m",
        files: &["Hy-MT3-1.8B-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "hy-mt3-7b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/tencent/Hy-MT3-7B-GGUF/resolve/main/Hy-MT3-7B-Q4_K_M.gguf",
        ),
        dir_name: "hy-mt3-7b-q4-k-m",
        files: &["Hy-MT3-7B-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "hy-mt3-30b-a3b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/tencent/Hy-MT3-30B-A3B-GGUF/resolve/main/Hy-MT3-30B-A3B-Q4_K_M.gguf",
        ),
        dir_name: "hy-mt3-30b-a3b-q4-k-m",
        files: &["Hy-MT3-30B-A3B-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "plamo-3-translate-0.8b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_K_M.gguf",
        ),
        dir_name: "plamo-3-translate-0.8b-q4-k-m",
        files: &["plamo-3-translate-0.8b-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "plamo-3-translate-2b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF/resolve/main/plamo-3-translate-2b-Q4_K_M.gguf",
        ),
        dir_name: "plamo-3-translate-2b-q4-k-m",
        files: &["plamo-3-translate-2b-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "plamo-3-translate-8b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/pfnet/plamo-3-translate-8b-GGUF/resolve/main/plamo-3-translate-8b-Q4_K_M.gguf",
        ),
        dir_name: "plamo-3-translate-8b-q4-k-m",
        files: &["plamo-3-translate-8b-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "plamo-3-translate-31b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/pfnet/plamo-3-translate-31b-GGUF/resolve/main/plamo-3-translate-31b-Q4_K_M.gguf",
        ),
        dir_name: "plamo-3-translate-31b-q4-k-m",
        files: &["plamo-3-translate-31b-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "translategemma-4b-it-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/Menterium/translategemma-4b-it-GGUF/resolve/main/translategemma-4b-it-Q4_K_M.gguf",
        ),
        dir_name: "translategemma-4b-it-q4-k-m",
        files: &["translategemma-4b-it-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "translategemma-12b-it-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/translategemma-12b-it-GGUF/resolve/main/translategemma-12b-it.Q4_K_M.gguf",
        ),
        dir_name: "translategemma-12b-it-q4-k-m",
        files: &["translategemma-12b-it.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "translategemma-27b-it-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/translategemma-27b-it-GGUF/resolve/main/translategemma-27b-it.Q4_K_M.gguf",
        ),
        dir_name: "translategemma-27b-it-q4-k-m",
        files: &["translategemma-27b-it.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "lfm2-350m-enjp-mt-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/LiquidAI/LFM2-350M-ENJP-MT-GGUF/resolve/main/LFM2-350M-ENJP-MT-Q4_K_M.gguf",
        ),
        dir_name: "lfm2-350m-enjp-mt-q4-k-m",
        files: &["LFM2-350M-ENJP-MT-Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "tower-plus-2b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/DZgas/Tower-Plus-2B-GGUF/resolve/main/Tower-Plus-2B.Q4_K_M.gguf",
        ),
        dir_name: "tower-plus-2b-q4-k-m",
        files: &["Tower-Plus-2B.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "tower-plus-9b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/Tower-Plus-9B-GGUF/resolve/main/Tower-Plus-9B.Q4_K_M.gguf",
        ),
        dir_name: "tower-plus-9b-q4-k-m",
        files: &["Tower-Plus-9B.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "tower-plus-72b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/Tower-Plus-72B-GGUF/resolve/main/Tower-Plus-72B.Q4_K_M.gguf",
        ),
        dir_name: "tower-plus-72b-q4-k-m",
        files: &["Tower-Plus-72B.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "eurollm-1.7b-instruct-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/EuroLLM-1.7B-Instruct-GGUF/resolve/main/EuroLLM-1.7B-Instruct.Q4_K_M.gguf",
        ),
        dir_name: "eurollm-1.7b-instruct-q4-k-m",
        files: &["EuroLLM-1.7B-Instruct.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "eurollm-9b-instruct-2512-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/EuroLLM-9B-Instruct-2512-GGUF/resolve/main/EuroLLM-9B-Instruct-2512.Q4_K_M.gguf",
        ),
        dir_name: "eurollm-9b-instruct-2512-q4-k-m",
        files: &["EuroLLM-9B-Instruct-2512.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "eurollm-22b-instruct-2512-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/EuroLLM-22B-Instruct-2512-GGUF/resolve/main/EuroLLM-22B-Instruct-2512.Q4_K_M.gguf",
        ),
        dir_name: "eurollm-22b-instruct-2512-q4-k-m",
        files: &["EuroLLM-22B-Instruct-2512.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "seed-x-ppo-7b-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/Seed-X-PPO-7B-GGUF/resolve/main/Seed-X-PPO-7B.Q4_K_M.gguf",
        ),
        dir_name: "seed-x-ppo-7b-q4-k-m",
        files: &["Seed-X-PPO-7B.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "gemmax2-28-2b-v0-2-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/GemmaX2-28-2B-v0.2-GGUF/resolve/main/GemmaX2-28-2B-v0.2.Q4_K_M.gguf",
        ),
        dir_name: "gemmax2-28-2b-v0-2-q4-k-m",
        files: &["GemmaX2-28-2B-v0.2.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "gemmax2-28-9b-v0-2-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/GemmaX2-28-9B-v0.2-GGUF/resolve/main/GemmaX2-28-9B-v0.2.Q4_K_M.gguf",
        ),
        dir_name: "gemmax2-28-9b-v0-2-q4-k-m",
        files: &["GemmaX2-28-9B-v0.2.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "milmmt-46-1b-v1-0-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/MiLMMT-46-1B-v1.0-GGUF/resolve/main/MiLMMT-46-1B-v1.0.Q4_K_M.gguf",
        ),
        dir_name: "milmmt-46-1b-v1-0-q4-k-m",
        files: &["MiLMMT-46-1B-v1.0.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "milmmt-46-4b-v1-0-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/MiLMMT-46-4B-v1.0-GGUF/resolve/main/MiLMMT-46-4B-v1.0.Q4_K_M.gguf",
        ),
        dir_name: "milmmt-46-4b-v1-0-q4-k-m",
        files: &["MiLMMT-46-4B-v1.0.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "milmmt-46-12b-v1-0-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/MiLMMT-46-12B-v1.0-GGUF/resolve/main/MiLMMT-46-12B-v1.0.Q4_K_M.gguf",
        ),
        dir_name: "milmmt-46-12b-v1-0-q4-k-m",
        files: &["MiLMMT-46-12B-v1.0.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "alma-7b-r-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/cstr/ALMA-7B-R-GGUF/resolve/main/ALMA-7B-R-q4-k-m.gguf",
        ),
        dir_name: "alma-7b-r-q4-k-m",
        files: &["ALMA-7B-R-q4-k-m.gguf"],
    },
    DownloadableModel {
        id: "alma-13b-r-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/j0park/ALMA-13B-R-Q4_K_M-GGUF/resolve/main/alma-13b-r-q4_k_m.gguf",
        ),
        dir_name: "alma-13b-r-q4-k-m",
        files: &["alma-13b-r-q4_k_m.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group1-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group1-GGUF/resolve/main/X-ALMA-13B-Group1.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group1-q4-k-m",
        files: &["X-ALMA-13B-Group1.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group2-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group2-GGUF/resolve/main/X-ALMA-13B-Group2.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group2-q4-k-m",
        files: &["X-ALMA-13B-Group2.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group3-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group3-GGUF/resolve/main/X-ALMA-13B-Group3.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group3-q4-k-m",
        files: &["X-ALMA-13B-Group3.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group4-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group4-GGUF/resolve/main/X-ALMA-13B-Group4.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group4-q4-k-m",
        files: &["X-ALMA-13B-Group4.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group5-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group5-GGUF/resolve/main/X-ALMA-13B-Group5.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group5-q4-k-m",
        files: &["X-ALMA-13B-Group5.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group6-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group6-GGUF/resolve/main/X-ALMA-13B-Group6.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group6-q4-k-m",
        files: &["X-ALMA-13B-Group6.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group7-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group7-GGUF/resolve/main/X-ALMA-13B-Group7.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group7-q4-k-m",
        files: &["X-ALMA-13B-Group7.Q4_K_M.gguf"],
    },
    DownloadableModel {
        id: "x-alma-13b-group8-q4-k-m",
        source: ModelSource::Gguf(
            "https://huggingface.co/mradermacher/X-ALMA-13B-Group8-GGUF/resolve/main/X-ALMA-13B-Group8.Q4_K_M.gguf",
        ),
        dir_name: "x-alma-13b-group8-q4-k-m",
        files: &["X-ALMA-13B-Group8.Q4_K_M.gguf"],
    },
    // --- Transcription : modèles hors-ligne (phrase par phrase) ---
    DownloadableModel {
        id: "parakeet-tdt-0.6b-v2",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
            files: &[
                hf("encoder.int8.onnx", "encoder.int8.onnx"),
                hf("decoder.int8.onnx", "decoder.int8.onnx"),
                hf("joiner.int8.onnx", "joiner.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "parakeet-tdt-0.6b-v2",
        files: &[
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "joiner.int8.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "parakeet-tdt-0.6b-redux",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-redux",
            files: &[
                hf("encoder.onnx", "encoder.onnx"),
                hf("encoder.weights", "encoder.weights"),
                hf("decoder.onnx", "decoder.onnx"),
                hf("joiner.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "parakeet-tdt-0.6b-redux",
        files: &[
            "encoder.onnx",
            "encoder.weights",
            "decoder.onnx",
            "joiner.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "canary-180m-flash",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-nemo-canary-180m-flash-en-es-de-fr-int8",
            files: &[
                hf("encoder.int8.onnx", "encoder.int8.onnx"),
                hf("decoder.int8.onnx", "decoder.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "canary-180m-flash",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "sensevoice-small-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09",
            files: &[
                hf("model.int8.onnx", "model.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "sensevoice-small-int8",
        files: &["model.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "sensevoice-small-fp32",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
            files: &[
                hf("model.onnx", "model.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "sensevoice-small-fp32",
        files: &["model.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "cohere-transcribe-nano-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-cohere-transcribe-2.0-nano-int8",
            files: &[
                hf("cohere-encoder.int8.onnx", "cohere-encoder.int8.onnx"),
                hf("cohere-decoder.int8.onnx", "cohere-decoder.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "cohere-transcribe-nano-int8",
        files: &[
            "cohere-encoder.int8.onnx",
            "cohere-decoder.int8.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "cohere-transcribe-nano-fp32",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-cohere-transcribe-2.0-nano",
            files: &[
                hf("cohere-encoder.onnx", "cohere-encoder.onnx"),
                hf("cohere-decoder.onnx", "cohere-decoder.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "cohere-transcribe-nano-fp32",
        files: &["cohere-encoder.onnx", "cohere-decoder.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "qwen3-asr-0.6b",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2",
        ),
        dir_name: "sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25",
        files: &[
            "conv_frontend.onnx",
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "tokenizer/merges.txt",
            "tokenizer/tokenizer_config.json",
            "tokenizer/vocab.json",
        ],
    },
    DownloadableModel {
        id: "qwen3-asr-1.7b",
        source: ModelSource::HuggingFace {
            repo: "chinayin/sherpa-onnx-qwen3-asr-1.7B-int8",
            files: &[
                hf("conv_frontend.onnx", "conv_frontend.onnx"),
                hf("encoder.int8.onnx", "encoder.int8.onnx"),
                hf("decoder.int8.onnx", "decoder.int8.onnx"),
                hf("decoder.int8.onnx.data", "decoder.int8.onnx.data"),
                hf("tokenizer/config.json", "tokenizer/config.json"),
                hf(
                    "tokenizer/generation_config.json",
                    "tokenizer/generation_config.json",
                ),
                hf("tokenizer/merges.txt", "tokenizer/merges.txt"),
                hf(
                    "tokenizer/tokenizer_config.json",
                    "tokenizer/tokenizer_config.json",
                ),
                hf("tokenizer/vocab.json", "tokenizer/vocab.json"),
            ],
        },
        dir_name: "qwen3-asr-1.7b",
        files: &[
            "conv_frontend.onnx",
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "decoder.int8.onnx.data",
            "tokenizer/config.json",
            "tokenizer/generation_config.json",
            "tokenizer/merges.txt",
            "tokenizer/tokenizer_config.json",
            "tokenizer/vocab.json",
        ],
    },
    DownloadableModel {
        id: "moonshine-tiny-en-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-moonshine-tiny-en-int8",
            files: &[
                hf("preprocess.onnx", "preprocess.onnx"),
                hf("encode.int8.onnx", "encode.int8.onnx"),
                hf("uncached_decode.int8.onnx", "uncached_decode.int8.onnx"),
                hf("cached_decode.int8.onnx", "cached_decode.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "moonshine-tiny-en-int8",
        files: &[
            "preprocess.onnx",
            "encode.int8.onnx",
            "uncached_decode.int8.onnx",
            "cached_decode.int8.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "moonshine-base-en-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-moonshine-base-en-int8",
            files: &[
                hf("preprocess.onnx", "preprocess.onnx"),
                hf("encode.int8.onnx", "encode.int8.onnx"),
                hf("uncached_decode.int8.onnx", "uncached_decode.int8.onnx"),
                hf("cached_decode.int8.onnx", "cached_decode.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "moonshine-base-en-int8",
        files: &[
            "preprocess.onnx",
            "encode.int8.onnx",
            "uncached_decode.int8.onnx",
            "cached_decode.int8.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "moonshine-v2-base-ar",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-ar-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-ar-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-base-en",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-en-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-base-es",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-es-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-es-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-base-ja",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-ja-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-ja-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-base-uk",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-uk-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-uk-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-base-vi",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-vi-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-vi-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-base-zh",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-zh-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-base-zh-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-tiny-en",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-tiny-ja",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-tiny-ja-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-tiny-ja-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "moonshine-v2-tiny-ko",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-tiny-ko-quantized-2026-02-27.tar.bz2",
        ),
        dir_name: "sherpa-onnx-moonshine-tiny-ko-quantized-2026-02-27",
        files: &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-tiny-en",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-tiny.en",
            files: &[
                hf("tiny.en-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("tiny.en-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("tiny.en-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-tiny-en",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-base",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-base",
            files: &[
                hf("base-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("base-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("base-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-base",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-small",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-small",
            files: &[
                hf("small-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("small-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("small-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-small",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-small-en",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-small.en",
            files: &[
                hf("small.en-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("small.en-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("small.en-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-small-en",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-medium",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-medium",
            files: &[
                hf("medium-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("medium-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("medium-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-medium",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-turbo",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-turbo",
            files: &[
                hf("turbo-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("turbo-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("turbo-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-turbo",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-large-v3",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-large-v3",
            files: &[
                hf("large-v3-encoder.int8.onnx", "encoder.int8.onnx"),
                hf("large-v3-decoder.int8.onnx", "decoder.int8.onnx"),
                hf("large-v3-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-large-v3",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "whisper-distil-large-v3",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-whisper-distil-large-v3",
            files: &[
                hf(
                    "distil-large-v3-encoder.int8.onnx",
                    "encoder.int8.onnx",
                ),
                hf(
                    "distil-large-v3-decoder.int8.onnx",
                    "decoder.int8.onnx",
                ),
                hf("distil-large-v3-tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "whisper-distil-large-v3",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "funasr-nano-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30",
            files: &[
                hf("encoder_adaptor.int8.onnx", "encoder_adaptor.int8.onnx"),
                hf("llm.int8.onnx", "llm.int8.onnx"),
                hf("embedding.int8.onnx", "embedding.int8.onnx"),
                hf("Qwen3-0.6B/merges.txt", "Qwen3-0.6B/merges.txt"),
                hf("Qwen3-0.6B/tokenizer.json", "Qwen3-0.6B/tokenizer.json"),
                hf("Qwen3-0.6B/vocab.json", "Qwen3-0.6B/vocab.json"),
            ],
        },
        dir_name: "funasr-nano-int8",
        files: &[
            "encoder_adaptor.int8.onnx",
            "llm.int8.onnx",
            "embedding.int8.onnx",
            "Qwen3-0.6B/merges.txt",
            "Qwen3-0.6B/tokenizer.json",
            "Qwen3-0.6B/vocab.json",
        ],
    },
    DownloadableModel {
        id: "paraformer-zh-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-paraformer-zh-int8-2025-10-07",
            files: &[
                hf("model.int8.onnx", "model.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "paraformer-zh-int8",
        files: &["model.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "omnilingual-asr-1b-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-omnilingual-asr-1600-languages-1B-ctc-int8-2025-11-12",
            files: &[
                hf("model.int8.onnx", "model.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "omnilingual-asr-1b-int8",
        files: &["model.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "fireredasr-large-zh-en",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-fire-red-asr-large-zh_en-2025-02-16",
            files: &[
                hf("encoder.int8.onnx", "encoder.int8.onnx"),
                hf("decoder.int8.onnx", "decoder.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "fireredasr-large-zh-en",
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "dolphin-base-multi-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-dolphin-base-ctc-multi-lang-int8-2025-04-02",
            files: &[
                hf("model.int8.onnx", "model.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "dolphin-base-multi-int8",
        files: &["model.int8.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "dolphin-small-multi-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-dolphin-small-ctc-multi-lang-int8-2025-04-02",
            files: &[
                hf("model.int8.onnx", "model.int8.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "dolphin-small-multi-int8",
        files: &["model.int8.onnx", "tokens.txt"],
    },
    // --- Transcription : modèles en continu (streaming) ---
    DownloadableModel {
        id: "nemotron-streaming-en-0.6b-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14",
            files: &[
                hf("encoder.int8.onnx", "encoder.onnx"),
                hf("decoder.int8.onnx", "decoder.onnx"),
                hf("joiner.int8.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "nemotron-streaming-en-0.6b-int8",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "nemotron-3.5-streaming-0.6b-int8",
        source: ModelSource::TarBz2(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2",
        ),
        dir_name: "sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11",
        files: &[
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "joiner.int8.onnx",
            "tokens.txt",
        ],
    },
    DownloadableModel {
        id: "zipformer-streaming-fr-kroko",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-fr-kroko-2025-08-06",
            files: &[
                hf("encoder.onnx", "encoder.onnx"),
                hf("decoder.onnx", "decoder.onnx"),
                hf("joiner.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-fr-kroko",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-en-kroko",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06",
            files: &[
                hf("encoder.onnx", "encoder.onnx"),
                hf("decoder.onnx", "decoder.onnx"),
                hf("joiner.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-en-kroko",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-de-kroko",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-de-kroko-2025-08-06",
            files: &[
                hf("encoder.onnx", "encoder.onnx"),
                hf("decoder.onnx", "decoder.onnx"),
                hf("joiner.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-de-kroko",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-fr-2023",
        source: ModelSource::HuggingFace {
            repo: "shaojieli/sherpa-onnx-streaming-zipformer-fr-2023-04-14",
            files: &[
                hf(
                    "encoder-epoch-29-avg-9-with-averaged-model.int8.onnx",
                    "encoder.onnx",
                ),
                hf(
                    "decoder-epoch-29-avg-9-with-averaged-model.onnx",
                    "decoder.onnx",
                ),
                hf(
                    "joiner-epoch-29-avg-9-with-averaged-model.onnx",
                    "joiner.onnx",
                ),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-fr-2023",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-en-2023",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-02-21",
            files: &[
                hf("encoder-epoch-99-avg-1.int8.onnx", "encoder.onnx"),
                hf("decoder-epoch-99-avg-1.onnx", "decoder.onnx"),
                hf("joiner-epoch-99-avg-1.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-en-2023",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-ru-vosk-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16",
            files: &[
                hf("encoder.int8.onnx", "encoder.onnx"),
                hf("decoder.onnx", "decoder.onnx"),
                hf("joiner.int8.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-ru-vosk-int8",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-zh-int8",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30",
            files: &[
                hf("encoder.int8.onnx", "encoder.onnx"),
                hf("decoder.onnx", "decoder.onnx"),
                hf("joiner.int8.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-zh-int8",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    DownloadableModel {
        id: "zipformer-streaming-bilingual-zh-en",
        source: ModelSource::HuggingFace {
            repo: "csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20",
            files: &[
                hf("encoder-epoch-99-avg-1.int8.onnx", "encoder.onnx"),
                hf("decoder-epoch-99-avg-1.onnx", "decoder.onnx"),
                hf("joiner-epoch-99-avg-1.int8.onnx", "joiner.onnx"),
                hf("tokens.txt", "tokens.txt"),
            ],
        },
        dir_name: "zipformer-streaming-bilingual-zh-en",
        files: &["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"],
    },
    // --- Transcription : Vosk (archives .zip, très légères) ---
    DownloadableModel {
        id: "vosk-small-en-us",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/en/vosk-model-small-en-us-0.15-onnx-int8.zip",
        ),
        dir_name: "vosk-small-en-us",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-en-in",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/en/vosk-model-small-en-in-0.4-onnx-int8.zip",
        ),
        dir_name: "vosk-small-en-in",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-en-us-lgraph",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/en/vosk-model-en-us-0.22-lgraph-onnx-int8.zip",
        ),
        dir_name: "vosk-en-us-lgraph",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-fr",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/fr/vosk-model-small-fr-0.22-onnx-int8.zip",
        ),
        dir_name: "vosk-small-fr",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-fr-pguyot",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/fr/vosk-model-small-fr-pguyot-0.3-onnx-int8.zip",
        ),
        dir_name: "vosk-small-fr-pguyot",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-de",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/de/vosk-model-small-de-0.15-onnx-int8.zip",
        ),
        dir_name: "vosk-small-de",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-de-zamia",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/de/vosk-model-small-de-zamia-0.3-onnx-int8.zip",
        ),
        dir_name: "vosk-small-de-zamia",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-cn",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/cn/vosk-model-small-cn-0.22-onnx-int8.zip",
        ),
        dir_name: "vosk-small-cn",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-ja",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/ja/vosk-model-small-ja-0.22-onnx-int8.zip",
        ),
        dir_name: "vosk-small-ja",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-ko",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/ko/vosk-model-small-ko-0.22-onnx.zip",
        ),
        dir_name: "vosk-small-ko",
        files: VOSK_FILES_FP32,
    },
    DownloadableModel {
        id: "vosk-small-uk-nano",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/uk/vosk-model-small-uk-v3-nano-onnx-int8.zip",
        ),
        dir_name: "vosk-small-uk-nano",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-uk-small",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/uk/vosk-model-small-uk-v3-small-onnx-int8.zip",
        ),
        dir_name: "vosk-small-uk-small",
        files: VOSK_FILES_INT8,
    },
    DownloadableModel {
        id: "vosk-small-vn",
        source: ModelSource::Zip(
            "https://huggingface.co/csukuangfj/vosk-models-onnx/resolve/main/asr/vn/vosk-model-small-vn-0.4-onnx-int8.zip",
        ),
        dir_name: "vosk-small-vn",
        files: VOSK_FILES_INT8,
    },
];

#[derive(Default)]
struct ModelState {
    /// Identifiants des modèles en cours d'installation.
    installing: Mutex<HashSet<String>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelInstallEvent {
    id: String,
    /// "downloading", "extracting", "done" ou "error".
    phase: &'static str,
    received: u64,
    total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

fn find_downloadable_model(id: &str) -> Result<&'static DownloadableModel, String> {
    DOWNLOADABLE_MODELS
        .iter()
        .find(|model| model.id == id)
        .ok_or_else(|| format!("Unknown model: {id}"))
}

/// Dossier de stockage des modèles : `<app data>/models`.
fn models_root(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Cannot find the app data folder: {err}"))?;
    Ok(data_dir.join("models"))
}

fn model_files_present(dir: &Path, model: &DownloadableModel) -> bool {
    model.files.iter().all(|file| dir.join(file).is_file())
}

fn emit_model_event(
    app: &AppHandle,
    id: &str,
    phase: &'static str,
    received: u64,
    total: Option<u64>,
    message: Option<String>,
) {
    let _ = app.emit(
        MODEL_INSTALL_EVENT,
        ModelInstallEvent {
            id: id.to_string(),
            phase,
            received,
            total,
            message,
        },
    );
}

/// Taille maximale extraite d'une archive de modèle (protège contre les
/// archives piégées qui rempliraient tout l'espace disque).
const MAX_EXTRACTED_BYTES: u64 = 16 * 1024 * 1024 * 1024;

/// Télécharge `url` dans `dest` (fichier .part) avec progression.
fn download_model_file(app: &AppHandle, id: &str, url: &str, dest: &Path) -> Result<(), String> {
    emit_model_event(app, id, "downloading", 0, None, None);

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(30))
        .timeout_read(Duration::from_secs(60))
        .build();
    let response = agent
        .get(url)
        .call()
        .map_err(|err| format!("Download failed: {err}"))?;
    let total = response
        .header("Content-Length")
        .and_then(|value| value.parse::<u64>().ok());

    let mut reader = response.into_reader();
    let mut file = fs::File::create(dest)
        .map_err(|err| format!("Cannot create the download file: {err}"))?;
    let mut buffer = vec![0u8; 128 * 1024];
    let mut received: u64 = 0;
    let mut last_emit = Instant::now();
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|err| format!("Download interrupted: {err}"))?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])
            .map_err(|err| format!("Cannot write the download file: {err}"))?;
        received += read as u64;
        if last_emit.elapsed() >= Duration::from_millis(200) {
            emit_model_event(app, id, "downloading", received, total, None);
            last_emit = Instant::now();
        }
    }
    file.flush()
        .map_err(|err| format!("Cannot write the download file: {err}"))?;
    emit_model_event(app, id, "downloading", received, total, None);
    Ok(())
}

/// Télécharge l'archive, l'extrait dans un dossier temporaire puis déplace le
/// dossier extrait vers `<app data>/models/<dir_name>`.
fn install_model_tar_bz2(
    app: &AppHandle,
    model: &DownloadableModel,
    url: &str,
    root: &Path,
    target_dir: &Path,
) -> Result<(), String> {
    let archive_path = root.join(format!("{}.tar.bz2", model.dir_name));
    let part_path = root.join(format!("{}.part", model.dir_name));
    let tmp_dir = root.join(format!(".{}.installing", model.id));

    let result = (|| -> Result<(), String> {
        // 1. Téléchargement dans un fichier .part, renommé seulement une fois complet.
        download_model_file(app, model.id, url, &part_path)?;
        // Un fichier resté d'un essai interrompu bloquerait le renommage sous Windows.
        let _ = fs::remove_file(&archive_path);
        fs::rename(&part_path, &archive_path)
            .map_err(|err| format!("Cannot save the archive: {err}"))?;

        // 2. Extraction dans un dossier temporaire, puis déplacement vers le dossier final.
        emit_model_event(app, model.id, "extracting", 0, None, None);
        if tmp_dir.exists() {
            fs::remove_dir_all(&tmp_dir)
                .map_err(|err| format!("Cannot clean the temporary folder: {err}"))?;
        }
        fs::create_dir_all(&tmp_dir)
            .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;

        let unpack = (|| -> Result<(), String> {
            let file = fs::File::open(&archive_path)
                .map_err(|err| format!("Cannot open the archive: {err}"))?;
            let decoder = bzip2::read::BzDecoder::new(file);
            let mut archive = tar::Archive::new(decoder);
            let entries = archive
                .entries()
                .map_err(|err| format!("Cannot extract the archive: {err}"))?;
            let mut total_bytes: u64 = 0;
            for entry in entries {
                let mut entry =
                    entry.map_err(|err| format!("Cannot extract the archive: {err}"))?;
                let entry_type = entry.header().entry_type();
                // Seuls les fichiers et dossiers ordinaires sont extraits ; les
                // liens (symboliques ou physiques) et appareils sont ignorés.
                if !entry_type.is_file() && !entry_type.is_dir() {
                    continue;
                }
                let path = entry
                    .path()
                    .map_err(|err| format!("Cannot extract the archive: {err}"))?
                    .into_owned();
                let mut components = path.components();
                // Tout doit rester dans le dossier du modèle, sans « .. » ni racine.
                match components.next() {
                    Some(Component::Normal(first)) if first == OsStr::new(model.dir_name) => {}
                    _ => continue,
                }
                if !components.all(|component| matches!(component, Component::Normal(_))) {
                    continue;
                }
                let out_path = tmp_dir.join(&path);
                if entry_type.is_dir() {
                    fs::create_dir_all(&out_path)
                        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                } else {
                    if let Some(parent) = out_path.parent() {
                        fs::create_dir_all(parent)
                            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                    }
                    let mut out = fs::File::create(&out_path)
                        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                    let copied = std::io::copy(&mut entry, &mut out)
                        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                    total_bytes = total_bytes.saturating_add(copied);
                    if total_bytes > MAX_EXTRACTED_BYTES {
                        return Err("The archive is too large.".to_string());
                    }
                }
            }
            Ok(())
        })();
        if let Err(err) = unpack {
            return Err(err);
        }

        let extracted_dir = tmp_dir.join(model.dir_name);
        if !extracted_dir.is_dir() {
            return Err("The archive does not contain the expected model folder.".to_string());
        }
        if target_dir.exists() {
            fs::remove_dir_all(target_dir)
                .map_err(|err| format!("Cannot replace the existing model folder: {err}"))?;
        }
        fs::rename(&extracted_dir, target_dir)
            .map_err(|err| format!("Cannot move the model folder: {err}"))?;
        Ok(())
    })();

    // Nettoyage : archive, fichier partiel et dossier temporaire.
    let _ = fs::remove_dir_all(&tmp_dir);
    let _ = fs::remove_file(&archive_path);
    let _ = fs::remove_file(&part_path);
    result
}

/// Télécharge une archive `.zip` (modèles Vosk), retire son dossier racine
/// et installe le contenu dans `<app data>/models/<dir_name>`.
fn install_model_zip(
    app: &AppHandle,
    model: &DownloadableModel,
    url: &str,
    root: &Path,
    target_dir: &Path,
) -> Result<(), String> {
    let archive_path = root.join(format!("{}.zip", model.dir_name));
    let part_path = root.join(format!("{}.zip.part", model.dir_name));
    let tmp_dir = root.join(format!(".{}.installing", model.id));

    let result = (|| -> Result<(), String> {
        download_model_file(app, model.id, url, &part_path)?;
        let _ = fs::remove_file(&archive_path);
        fs::rename(&part_path, &archive_path)
            .map_err(|err| format!("Cannot save the archive: {err}"))?;

        emit_model_event(app, model.id, "extracting", 0, None, None);
        if tmp_dir.exists() {
            fs::remove_dir_all(&tmp_dir)
                .map_err(|err| format!("Cannot clean the temporary folder: {err}"))?;
        }
        fs::create_dir_all(&tmp_dir)
            .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;

        let unpack = (|| -> Result<(), String> {
            let file = fs::File::open(&archive_path)
                .map_err(|err| format!("Cannot open the archive: {err}"))?;
            let mut archive = zip::ZipArchive::new(file)
                .map_err(|err| format!("Cannot read the archive: {err}"))?;
            let mut total_bytes: u64 = 0;
            for index in 0..archive.len() {
                let mut entry = archive
                    .by_index(index)
                    .map_err(|err| format!("Cannot read the archive: {err}"))?;
                let Some(enclosed) = entry.enclosed_name() else {
                    continue;
                };
                // L'archive Vosk contient un dossier racine : on l'enlève.
                let relative: PathBuf = enclosed.components().skip(1).collect();
                if relative.as_os_str().is_empty() {
                    continue;
                }
                let out_path = tmp_dir.join(&relative);
                if entry.is_dir() {
                    fs::create_dir_all(&out_path)
                        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                } else {
                    if let Some(parent) = out_path.parent() {
                        fs::create_dir_all(parent)
                            .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                    }
                    let mut out = fs::File::create(&out_path)
                        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                    let copied = std::io::copy(&mut entry, &mut out)
                        .map_err(|err| format!("Cannot extract the archive: {err}"))?;
                    total_bytes = total_bytes.saturating_add(copied);
                    if total_bytes > MAX_EXTRACTED_BYTES {
                        return Err("The archive is too large.".to_string());
                    }
                }
            }
            Ok(())
        })();
        if let Err(err) = unpack {
            return Err(err);
        }

        if target_dir.exists() {
            fs::remove_dir_all(target_dir)
                .map_err(|err| format!("Cannot replace the existing model folder: {err}"))?;
        }
        fs::rename(&tmp_dir, target_dir)
            .map_err(|err| format!("Cannot move the model folder: {err}"))?;
        Ok(())
    })();

    let _ = fs::remove_dir_all(&tmp_dir);
    let _ = fs::remove_file(&archive_path);
    let _ = fs::remove_file(&part_path);
    result
}

/// Télécharge les fichiers d'un dépôt Hugging Face dans un dossier temporaire
/// puis déplace le tout vers `<app data>/models/<dir_name>`.
fn install_model_hugging_face(
    app: &AppHandle,
    model: &DownloadableModel,
    repo: &str,
    files: &[HfFile],
    root: &Path,
    target_dir: &Path,
) -> Result<(), String> {
    let tmp_dir = root.join(format!(".{}.installing", model.id));

    let result = (|| -> Result<(), String> {
        if tmp_dir.exists() {
            fs::remove_dir_all(&tmp_dir)
                .map_err(|err| format!("Cannot clean the temporary folder: {err}"))?;
        }
        fs::create_dir_all(&tmp_dir)
            .map_err(|err| format!("Cannot create the temporary folder: {err}"))?;

        for file in files {
            let url = format!(
                "https://huggingface.co/{repo}/resolve/main/{}",
                file.remote
            );
            let dest = tmp_dir.join(file.local);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|err| format!("Cannot create the model folder: {err}"))?;
            }
            download_model_file(app, model.id, &url, &dest)?;
        }

        if target_dir.exists() {
            fs::remove_dir_all(target_dir)
                .map_err(|err| format!("Cannot replace the existing model folder: {err}"))?;
        }
        fs::rename(&tmp_dir, target_dir)
            .map_err(|err| format!("Cannot move the model folder: {err}"))?;
        Ok(())
    })();

    let _ = fs::remove_dir_all(&tmp_dir);
    result
}

/// Télécharge le fichier GGUF directement dans `<app data>/models/<dir_name>`.
fn install_model_gguf(
    app: &AppHandle,
    model: &DownloadableModel,
    url: &str,
    root: &Path,
    target_dir: &Path,
) -> Result<(), String> {
    let file_name = model
        .files
        .first()
        .ok_or_else(|| "The model has no file to download.".to_string())?;
    let part_path = root.join(format!("{}.part", model.dir_name));

    let result = (|| -> Result<(), String> {
        // Téléchargement dans un fichier .part, renommé seulement une fois complet.
        download_model_file(app, model.id, url, &part_path)?;
        if target_dir.exists() {
            fs::remove_dir_all(target_dir)
                .map_err(|err| format!("Cannot replace the existing model folder: {err}"))?;
        }
        fs::create_dir_all(target_dir)
            .map_err(|err| format!("Cannot create the model folder: {err}"))?;
        let final_path = target_dir.join(file_name);
        // Un fichier resté d'un essai interrompu bloquerait le renommage sous Windows.
        let _ = fs::remove_file(&final_path);
        fs::rename(&part_path, &final_path)
            .map_err(|err| format!("Cannot save the model file: {err}"))?;
        Ok(())
    })();

    let _ = fs::remove_file(&part_path);
    result
}

/// Télécharge et installe le modèle (archive extraite ou fichier GGUF) dans
/// `<app data>/models/<dir_name>`. Les événements de progression sont
/// envoyés ; « done » / « error » sont émis par l'appelant une fois le verrou
/// d'installation libéré.
fn install_model_blocking(app: &AppHandle, model: &DownloadableModel) -> Result<(), String> {
    let root = models_root(app)?;
    fs::create_dir_all(&root).map_err(|err| format!("Cannot create the models folder: {err}"))?;
    let target_dir = root.join(model.dir_name);

    let result = match model.source {
        ModelSource::TarBz2(url) => install_model_tar_bz2(app, model, url, &root, &target_dir),
        ModelSource::Zip(url) => install_model_zip(app, model, url, &root, &target_dir),
        ModelSource::HuggingFace { repo, files } => {
            install_model_hugging_face(app, model, repo, files, &root, &target_dir)
        }
        ModelSource::Gguf(url) => install_model_gguf(app, model, url, &root, &target_dir),
    };

    result.and_then(|()| {
        if model_files_present(&target_dir, model) {
            Ok(())
        } else {
            let _ = fs::remove_dir_all(&target_dir);
            Err("The downloaded model is missing files.".to_string())
        }
    })
}

/// Liste les identifiants des modèles installés dans `<app data>/models`.
#[tauri::command]
fn list_installed_models(app: AppHandle) -> Vec<String> {
    match models_root(&app) {
        Ok(root) => DOWNLOADABLE_MODELS
            .iter()
            .filter(|model| model_files_present(&root.join(model.dir_name), model))
            .map(|model| model.id.to_string())
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// Démarre l'installation d'un modèle en arrière-plan (téléchargement puis
/// installation). La progression et la fin arrivent au front via `model-install`.
#[tauri::command]
fn install_model(app: AppHandle, state: State<'_, ModelState>, id: String) -> Result<(), String> {
    let model = find_downloadable_model(&id)?;
    {
        let mut installing = state
            .installing
            .lock()
            .map_err(|_| "Model state is locked".to_string())?;
        if !installing.insert(id.clone()) {
            return Ok(());
        }
    }

    let app_for_thread = app.clone();
    let id_for_thread = id.clone();
    thread::spawn(move || {
        let result = install_model_blocking(&app_for_thread, model);

        let state = app_for_thread.state::<ModelState>();
        if let Ok(mut installing) = state.installing.lock() {
            installing.remove(&id_for_thread);
        }

        match result {
            Ok(()) => emit_model_event(&app_for_thread, &id_for_thread, "done", 0, None, None),
            Err(message) => emit_model_event(
                &app_for_thread,
                &id_for_thread,
                "error",
                0,
                None,
                Some(message),
            ),
        }
    });
    Ok(())
}

/// Désinstalle un modèle : supprime ses fichiers de `<app data>/models`.
#[tauri::command]
fn uninstall_model(
    app: AppHandle,
    state: State<'_, ModelState>,
    transcription: State<'_, TranscriptionState>,
    translation: State<'_, TranslationState>,
    id: String,
) -> Result<(), String> {
    let model = find_downloadable_model(&id)?;
    {
        let installing = state
            .installing
            .lock()
            .map_err(|_| "Model state is locked".to_string())?;
        if installing.contains(&id) {
            return Err("The model is still installing.".to_string());
        }
    }

    let root = models_root(&app)?;
    let target_dir = root.join(model.dir_name);
    // Le moteur de traduction garde le fichier du modèle ouvert : on l'arrête
    // avant de supprimer le dossier (sous Windows, un fichier utilisé est verrouillé).
    translation.stop_if_model(&app, model.id);
    if target_dir.exists() {
        fs::remove_dir_all(&target_dir)
            .map_err(|err| format!("Cannot delete the model files: {err}"))?;
    }
    let _ = fs::remove_file(root.join(format!("{}.part", model.dir_name)));
    // Libère le modèle chargé en mémoire s'il correspond à celui qu'on supprime.
    let removed = match transcription.loaded.lock() {
        Ok(mut loaded) => {
            if loaded
                .as_ref()
                .is_some_and(|current| current.model_id.as_str() == model.id)
            {
                loaded.take()
            } else {
                None
            }
        }
        Err(_) => None,
    };
    if let Some(removed) = removed {
        let device = if removed.provider == "cuda" { "gpu" } else { "cpu" };
        emit_model_load(&app, "stt", "unloaded", &removed.model_id, device, None);
    }
    Ok(())
}

/// Processus `llama-server` qui exécute le modèle de traduction.
struct LlamaServer {
    child: Child,
    port: u16,
    model_id: String,
    device: String,
}

impl LlamaServer {
    /// Vrai si le processus s'est arrêté (plantage, modèle invalide…).
    fn is_dead(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for LlamaServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Moteur de traduction chargé, gardé entre deux messages pour éviter de
/// recharger le modèle à chaque phrase.
#[derive(Default)]
struct TranslationState {
    server: Mutex<Option<LlamaServer>>,
}

impl TranslationState {
    fn stop(&self) {
        if let Ok(mut guard) = self.server.lock() {
            guard.take();
        }
    }

    /// Arrête le moteur s'il utilise le modèle `model_id`.
    fn stop_if_model(&self, app: &AppHandle, model_id: &str) {
        let stopped = if let Ok(mut guard) = self.server.lock() {
            let matches = guard
                .as_ref()
                .is_some_and(|server| server.model_id == model_id);
            if matches {
                guard.take()
            } else {
                None
            }
        } else {
            None
        };
        if let Some(server) = stopped {
            emit_model_load(
                app,
                "translation",
                "unloaded",
                &server.model_id,
                &server.device,
                None,
            );
        }
    }
}

/// Chemin de `llama-server` pour le périphérique choisi (`cpu` ou `gpu`).
/// En mode GPU, le moteur CUDA téléchargé (données de l'application) est
/// prioritaire ; les ressources intégrées servent de secours.
fn llama_server_path(app: &AppHandle, device: &str) -> Result<PathBuf, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|err| format!("Cannot find the app resources: {err}"))?;
    let folder = if device == "gpu" { "cuda" } else { "cpu" };
    let file_name = llama_exe_name();
    let mut candidates = Vec::new();
    if device == "gpu" {
        if let Ok(dir) = cuda_llama_cuda_dir(app) {
            candidates.push(dir.join(file_name));
        }
    }
    candidates.push(resource_dir.join("llama-cpp").join(folder).join(file_name));
    if let Some(path) = candidates.into_iter().find(|path| path.is_file()) {
        Ok(path)
    } else if device == "gpu" {
        Err(
            "The CUDA translation engine is missing. Install the CUDA version in Options, then try again."
                .to_string(),
        )
    } else {
        Err(
            "The llama.cpp engine is missing. Run npm run setup:runtime, then restart Brume."
                .to_string(),
        )
    }
}

fn free_local_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|err| format!("Cannot find a free local port: {err}"))?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|err| format!("Cannot find a free local port: {err}"))
}

fn logs_dir(app: &AppHandle) -> Option<PathBuf> {
    let root = models_root(app).ok()?;
    let dir = root.parent()?.join("logs");
    fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// Dernières lignes non vides du journal de `llama-server` (pour les erreurs).
fn llama_log_tail(app: &AppHandle) -> Option<String> {
    let path = logs_dir(app)?.join("llama-server.log");
    let bytes = fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }
    let start = lines.len().saturating_sub(3);
    Some(lines[start..].join(" | "))
}

fn truncate_text(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

/// Lance `llama-server` sur un port local libre et attend qu'il soit prêt.
fn start_llama_server(
    app: &AppHandle,
    model: &DownloadableModel,
    model_path: &Path,
    device: &str,
) -> Result<LlamaServer, String> {
    let exe = llama_server_path(app, device)?;
    let port = free_local_port()?;

    let log_path = logs_dir(app)
        .ok_or_else(|| "Cannot create the logs folder.".to_string())?
        .join("llama-server.log");
    let log = fs::File::create(&log_path)
        .map_err(|err| format!("Cannot create the llama.cpp log file: {err}"))?;
    let log_err = log
        .try_clone()
        .map_err(|err| format!("Cannot create the llama.cpp log file: {err}"))?;

    let mut command = Command::new(&exe);
    command
        .arg("-m")
        .arg(model_path)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--ctx-size")
        .arg("4096")
        .arg("--parallel")
        .arg("1")
        .arg("--jinja")
        .arg("-ngl")
        .arg(if device == "gpu" { "99" } else { "0" })
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));
    // Évite d'ouvrir une fenêtre de console pour le moteur.
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .spawn()
        .map_err(|err| format!("Cannot start the llama.cpp engine: {err}"))?;

    let health_url = format!("http://127.0.0.1:{port}/health");
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(1))
        .timeout_read(Duration::from_secs(2))
        .build();
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let detail = llama_log_tail(app)
                    .map(|tail| format!(": {tail}"))
                    .unwrap_or_default();
                return Err(format!(
                    "The translation engine stopped during startup ({status}){detail}"
                ));
            }
            Ok(None) => {}
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Cannot check the translation engine: {err}"));
            }
        }
        if agent.get(&health_url).call().is_ok() {
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            let detail = llama_log_tail(app)
                .map(|tail| format!(": {tail}"))
                .unwrap_or_default();
            return Err(format!(
                "The translation engine took too long to load the model{detail}"
            ));
        }
        thread::sleep(Duration::from_millis(250));
    }

    Ok(LlamaServer {
        child,
        port,
        model_id: model.id.to_string(),
        device: device.to_string(),
    })
}

fn strip_thinking(text: &str) -> &str {
    match text.rsplit_once("</think>") {
        Some((_, rest)) => rest.trim(),
        None => text.trim(),
    }
}

/// Retire les marqueurs de fin que certains modèles recopient dans la réponse.
fn clean_translation_output(text: &str) -> &str {
    strip_thinking(text).trim_end_matches("<end_of_turn>").trim()
}

/// Langue connue de l'interface : code ISO 639-1, nom anglais et variantes
/// demandées par PLaMo (`zh-hans`) et MiLMMT (`Chinese (Simplified)`).
struct TranslationLang {
    code: &'static str,
    name: &'static str,
    plamo: &'static str,
    milmmt: &'static str,
}

const TRANSLATION_LANGS: &[TranslationLang] = &[
    TranslationLang { code: "fr", name: "French", plamo: "fr", milmmt: "French" },
    TranslationLang { code: "en", name: "English", plamo: "en", milmmt: "English" },
    TranslationLang { code: "es", name: "Spanish", plamo: "es", milmmt: "Spanish" },
    TranslationLang { code: "de", name: "German", plamo: "de", milmmt: "German" },
    TranslationLang { code: "it", name: "Italian", plamo: "it", milmmt: "Italian" },
    TranslationLang { code: "pt", name: "Portuguese", plamo: "pt", milmmt: "Portuguese" },
    TranslationLang { code: "ja", name: "Japanese", plamo: "ja", milmmt: "Japanese" },
    TranslationLang { code: "ko", name: "Korean", plamo: "ko", milmmt: "Korean" },
    TranslationLang {
        code: "zh",
        name: "Chinese",
        plamo: "zh-hans",
        milmmt: "Chinese (Simplified)",
    },
    TranslationLang { code: "ru", name: "Russian", plamo: "ru", milmmt: "Russian" },
];

/// Langue résolue à partir d'un code (« fr ») ou d'un nom anglais (« French »).
struct ResolvedLang {
    code: String,
    name: String,
    plamo: String,
    milmmt: String,
}

impl ResolvedLang {
    fn from(input: &str) -> Self {
        let trimmed = input.trim();
        let key = trimmed.to_lowercase();
        let found = TRANSLATION_LANGS.iter().find(|lang| {
            lang.code == key.as_str() || lang.name.eq_ignore_ascii_case(key.as_str())
        });
        match found {
            Some(lang) => Self {
                code: lang.code.to_string(),
                name: lang.name.to_string(),
                plamo: lang.plamo.to_string(),
                milmmt: lang.milmmt.to_string(),
            },
            None => Self {
                code: key.clone(),
                name: trimmed.to_string(),
                plamo: key,
                milmmt: trimmed.to_string(),
            },
        }
    }
}

/// Format de prompt attendu par chaque famille de modèles.
#[derive(Clone, Copy)]
enum PromptFamily {
    Generic,
    HyMt,
    Plamo,
    TranslateGemma,
    Lfm2,
    TowerPlus,
    EuroLlm,
    SeedX,
    GemmaX2,
    MiLmmt,
    AlmaR,
    XAlma,
}

/// Les modèles spécialisés en traduction ignorent un prompt générique :
/// chaque famille a son propre format, choisi à partir de l'identifiant.
fn prompt_family(model_id: &str) -> PromptFamily {
    if model_id.starts_with("hy-mt") {
        PromptFamily::HyMt
    } else if model_id.starts_with("plamo-3-translate") {
        PromptFamily::Plamo
    } else if model_id.starts_with("translategemma") {
        PromptFamily::TranslateGemma
    } else if model_id.starts_with("lfm2-350m-enjp") {
        PromptFamily::Lfm2
    } else if model_id.starts_with("tower-plus") {
        PromptFamily::TowerPlus
    } else if model_id.starts_with("eurollm") {
        PromptFamily::EuroLlm
    } else if model_id.starts_with("seed-x") {
        PromptFamily::SeedX
    } else if model_id.starts_with("gemmax2") {
        PromptFamily::GemmaX2
    } else if model_id.starts_with("milmmt") {
        PromptFamily::MiLmmt
    } else if model_id.starts_with("x-alma") {
        PromptFamily::XAlma
    } else if model_id.starts_with("alma-") {
        PromptFamily::AlmaR
    } else {
        PromptFamily::Generic
    }
}

enum PromptRequest {
    /// POST `/v1/chat/completions` (le template de chat du modèle est appliqué).
    Chat(serde_json::Value),
    /// POST `/completion` (prompt déjà formaté, sans template de chat).
    Completion(serde_json::Value),
}

/// Construit la requête adaptée au modèle avec la langue cible demandée.
fn build_translation_request(
    family: PromptFamily,
    model_id: &str,
    text: &str,
    source: &ResolvedLang,
    target: &ResolvedLang,
) -> PromptRequest {
    match family {
        // Hy-MT2 / Hy-MT3 : un seul message utilisateur, sans system prompt.
        PromptFamily::HyMt => {
            let prompt = format!(
                "Translate the following text into {}.\nNote that you should only output the translated result without any additional explanation:\n\n{}",
                target.name, text
            );
            let (top_p, top_k, repeat_penalty) = if model_id.starts_with("hy-mt3-30b-a3b") {
                (1.0, -1, 1.0)
            } else {
                (0.6, 20, 1.05)
            };
            PromptRequest::Chat(serde_json::json!({
                "messages": [{ "role": "user", "content": prompt }],
                "temperature": 0.7,
                "top_p": top_p,
                "top_k": top_k,
                "repeat_penalty": repeat_penalty,
                "max_tokens": 512,
                "stream": false
            }))
        }
        // PLaMo 3 Translate : la langue cible passe par chat_template_kwargs
        // (son template construit le prompt PFML3 tout seul).
        PromptFamily::Plamo => PromptRequest::Chat(serde_json::json!({
            "messages": [{ "role": "user", "content": text }],
            "chat_template_kwargs": {
                "source_lang": source.plamo.as_str(),
                "target_lang": target.plamo.as_str()
            },
            "temperature": 0,
            "max_tokens": 512,
            "stream": false
        })),
        // TranslateGemma : prompt complet rendu ici (son template exige une
        // structure de contenu que l'API chat de llama.cpp ne transmet pas).
        PromptFamily::TranslateGemma => {
            let source_label = format!("{} ({})", source.name, source.code);
            let target_label = format!("{} ({})", target.name, target.code);
            let prompt = format!(
                "<start_of_turn>user\nYou are a professional {source_label} to {target_label} translator. Your goal is to accurately convey the meaning and nuances of the original {} text while adhering to {} grammar, vocabulary, and cultural sensitivities.\nProduce only the {} translation, without any additional explanations or commentary. Please translate the following {} text into {}:\n\n\n{text}<end_of_turn>\n<start_of_turn>model\n",
                source.name, target.name, target.name, source.name, target.name
            );
            PromptRequest::Completion(serde_json::json!({
                "prompt": prompt,
                "temperature": 0,
                "n_predict": 512,
                "stream": false
            }))
        }
        // LFM2-350M-ENJP-MT : seul le system prompt fixe la direction.
        PromptFamily::Lfm2 => {
            let system = if target.code == "ja" {
                "Translate to Japanese."
            } else {
                "Translate to English."
            };
            PromptRequest::Chat(serde_json::json!({
                "messages": [
                    { "role": "system", "content": system },
                    { "role": "user", "content": text }
                ],
                "temperature": 0,
                "max_tokens": 512,
                "stream": false
            }))
        }
        // Tower+ : message utilisateur unique, langue cible en fin de prompt.
        PromptFamily::TowerPlus => {
            let prompt = format!(
                "Translate the following {} source text to {}:\n{}: {}\n{}:",
                source.name, target.name, source.name, text, target.name
            );
            PromptRequest::Chat(serde_json::json!({
                "messages": [{ "role": "user", "content": prompt }],
                "temperature": 0,
                "max_tokens": 512,
                "stream": false
            }))
        }
        // EuroLLM-Instruct : même prompt que Tower+, avec un system vide.
        PromptFamily::EuroLlm => {
            let prompt = format!(
                "Translate the following {} source text to {}:\n{}: {}\n{}:",
                source.name, target.name, source.name, text, target.name
            );
            PromptRequest::Chat(serde_json::json!({
                "messages": [
                    { "role": "system", "content": "" },
                    { "role": "user", "content": prompt }
                ],
                "temperature": 0,
                "max_tokens": 512,
                "stream": false
            }))
        }
        // Seed-X : prompt texte sans chat template, balise <code> à la fin.
        PromptFamily::SeedX => {
            let prompt = format!(
                "Translate the following {} sentence into {}:\n{} <{}>",
                source.name, target.name, text, target.code
            );
            PromptRequest::Completion(serde_json::json!({
                "prompt": prompt,
                "temperature": 0,
                "n_predict": 512,
                "stream": false
            }))
        }
        // GemmaX2-28 : prompt texte sans chat template.
        PromptFamily::GemmaX2 => {
            let prompt = format!(
                "Translate this from {} to {}:\n{}: {}\n{}:",
                source.name, target.name, source.name, text, target.name
            );
            PromptRequest::Completion(serde_json::json!({
                "prompt": prompt,
                "temperature": 0,
                "n_predict": 512,
                "stream": false
            }))
        }
        // MiLMMT-46 : prompt texte sans chat template, noms de langues propres
        // au modèle (« Chinese (Simplified) »).
        PromptFamily::MiLmmt => {
            let prompt = format!(
                "Translate this from {} to {}:\n{}: {}\n{}:",
                source.milmmt, target.milmmt, source.milmmt, text, target.milmmt
            );
            PromptRequest::Completion(serde_json::json!({
                "prompt": prompt,
                "temperature": 0,
                "n_predict": 512,
                "stream": false
            }))
        }
        // ALMA-R : prompt texte sans chat template.
        PromptFamily::AlmaR => {
            let prompt = format!(
                "Translate this from {} to {}:\n{}: {}\n{}:",
                source.name, target.name, source.name, text, target.name
            );
            PromptRequest::Completion(serde_json::json!({
                "prompt": prompt,
                "temperature": 0,
                "n_predict": 512,
                "stream": false
            }))
        }
        // X-ALMA : même prompt, dans le format d'instruction Mistral.
        PromptFamily::XAlma => {
            let prompt = format!(
                "[INST] Translate this from {} to {}:\n{}: {}\n{}: [/INST]",
                source.name, target.name, source.name, text, target.name
            );
            PromptRequest::Completion(serde_json::json!({
                "prompt": prompt,
                "temperature": 0,
                "n_predict": 512,
                "stream": false
            }))
        }
        // Modèle inconnu : ancien prompt générique.
        PromptFamily::Generic => {
            let system = format!(
                "You are a professional translator for VRChat chat. Translate the user's message from {} to {}. Keep the meaning, tone, names and slang. Output only the translation, without explanation or notes.",
                source.name, target.name
            );
            PromptRequest::Chat(serde_json::json!({
                "messages": [
                    { "role": "system", "content": system },
                    { "role": "user", "content": text }
                ],
                "temperature": 0.7,
                "top_p": 0.6,
                "top_k": 20,
                "repeat_penalty": 1.05,
                "max_tokens": 512,
                "stream": false
            }))
        }
    }
}

/// Envoie une requête JSON au moteur local et renvoie la réponse analysée.
fn post_translation_json(
    port: u16,
    path: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(120))
        .timeout_write(Duration::from_secs(30))
        .build();
    let response = match agent
        .post(&url)
        .set("Content-Type", "application/json")
        .send_string(&body.to_string())
    {
        Ok(response) => response,
        Err(ureq::Error::Status(code, response)) => {
            let detail = response.into_string().unwrap_or_default();
            let detail = detail.trim();
            return Err(if detail.is_empty() {
                format!("The translation engine returned an error (HTTP {code}).")
            } else {
                format!(
                    "The translation engine returned an error (HTTP {code}): {}",
                    truncate_text(detail, 300)
                )
            });
        }
        Err(err) => return Err(format!("The translation engine did not answer: {err}")),
    };
    let raw = response
        .into_string()
        .map_err(|err| format!("Cannot read the translation response: {err}"))?;
    serde_json::from_str(&raw).map_err(|err| format!("Invalid translation response: {err}"))
}

/// Envoie un texte au moteur de traduction et renvoie la traduction.
/// `from` et `to` sont les codes de langue de l'interface (« fr », « en », ...).
fn translate_with_server(
    server: &LlamaServer,
    text: &str,
    from: &str,
    to: &str,
) -> Result<String, String> {
    let source = ResolvedLang::from(from);
    let target = ResolvedLang::from(to);
    let family = prompt_family(&server.model_id);
    let request = build_translation_request(family, &server.model_id, text.trim(), &source, &target);
    let (path, body, is_chat) = match &request {
        PromptRequest::Chat(body) => ("/v1/chat/completions", body, true),
        PromptRequest::Completion(body) => ("/completion", body, false),
    };
    let value = post_translation_json(server.port, path, body)?;
    let raw = if is_chat {
        value["choices"][0]["message"]["content"].as_str()
    } else {
        value["content"].as_str()
    };
    let content = raw.map(clean_translation_output).unwrap_or("");
    if content.is_empty() {
        return Err("The translation model returned an empty response.".to_string());
    }
    Ok(content.to_string())
}

/// Démarre `llama-server` pour le modèle et le périphérique choisis s'il ne
/// tourne pas déjà avec ceux-ci, puis renvoie l'accès au moteur. Le moteur
/// reste chargé entre deux appels ; il est relancé si le modèle ou le
/// périphérique change.
fn ensure_translation_server<'a>(
    app: &AppHandle,
    state: &'a TranslationState,
    model_id: &str,
    device: &str,
) -> Result<MutexGuard<'a, Option<LlamaServer>>, String> {
    let model = find_downloadable_model(model_id)?;
    if !matches!(model.source, ModelSource::Gguf(_)) {
        return Err("This model is not a translation model.".to_string());
    }
    let root = models_root(app)?;
    let dir = root.join(model.dir_name);
    if !model_files_present(&dir, model) {
        return Err(
            "The translation model is not installed. Install it from the library first."
                .to_string(),
        );
    }
    let device = if device == "gpu" { "gpu" } else { "cpu" };
    if device == "gpu" {
        let status = cuda_availability(app);
        if !status.ready {
            let message = status
                .message
                .unwrap_or_else(|| "GPU (CUDA) is not available.".to_string());
            emit_model_load(
                app,
                "translation",
                "error",
                model.id,
                device,
                Some(message.clone()),
            );
            return Err(message);
        }
    }
    let model_path = dir.join(model.files[0]);

    let mut guard = state
        .server
        .lock()
        .map_err(|_| "Translation state is locked".to_string())?;
    let needs_start = match guard.as_ref() {
        Some(server) => server.model_id != model.id || server.device != device,
        None => true,
    };
    if needs_start {
        // Libère l'ancien moteur (et sa mémoire) avant de charger le nouveau.
        guard.take();
        emit_model_load(app, "translation", "loading", model.id, device, None);
        match start_llama_server(app, model, &model_path, device) {
            Ok(server) => {
                *guard = Some(server);
                emit_model_load(app, "translation", "loaded", model.id, device, None);
            }
            Err(message) => {
                emit_model_load(
                    app,
                    "translation",
                    "error",
                    model.id,
                    device,
                    Some(message.clone()),
                );
                return Err(message);
            }
        }
    }
    Ok(guard)
}

/// Charge le modèle de traduction et démarre son moteur pour le périphérique
/// choisi, sans attendre de message. Renvoie quand le moteur est prêt.
#[tauri::command(async)]
fn preload_translation(
    app: AppHandle,
    state: State<'_, TranslationState>,
    model_id: String,
    device: String,
) -> Result<(), String> {
    ensure_translation_server(&app, &state, &model_id, &device).map(|_| ())
}

/// Arrête le moteur de traduction et décharge le modèle (choix « None »).
#[tauri::command(async)]
fn unload_translation(
    app: AppHandle,
    translation: State<'_, TranslationState>,
) -> Result<(), String> {
    let stopped = {
        let mut server = translation
            .server
            .lock()
            .map_err(|_| "Translation state is locked".to_string())?;
        server.take()
    };
    if let Some(server) = stopped {
        emit_model_load(
            &app,
            "translation",
            "unloaded",
            &server.model_id,
            &server.device,
            None,
        );
    }
    Ok(())
}

/// Limites du chatbox VRChat : 144 caractères par message et 5 messages par
/// fenêtre de 5 secondes.
const VRCHAT_CHATBOX_MAX_CHARS: usize = 144;
const VRCHAT_CHATBOX_WINDOW: Duration = Duration::from_secs(5);
const VRCHAT_CHATBOX_MAX_PER_WINDOW: usize = 5;

/// Nettoie le texte pour OSC : pas de caractère de contrôle, espaces simples.
fn normalize_chatbox_text(text: &str) -> String {
    // Les caractères de contrôle (dont l'octet nul) casseraient le paquet OSC.
    let cleaned: String = text
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Découpe un texte en morceaux d'au plus `max_chars` unités UTF-16 (l'unité
/// comptée par le chatbox VRChat), sans couper les mots si possible.
fn split_chatbox_text(text: &str, max_chars: usize) -> Vec<String> {
    let limit = max_chars.clamp(16, VRCHAT_CHATBOX_MAX_CHARS);
    let mut chunks: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_units = 0usize;

    for word in text.split_whitespace() {
        let word_units = word.encode_utf16().count();
        if word_units > limit {
            // Mot plus long que la limite : on le coupe caractère par caractère.
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
                current_units = 0;
            }
            let mut part = String::new();
            let mut units = 0usize;
            for ch in word.chars() {
                let ch_units = ch.len_utf16();
                if units + ch_units > limit && !part.is_empty() {
                    chunks.push(std::mem::take(&mut part));
                    units = 0;
                }
                part.push(ch);
                units += ch_units;
            }
            if !part.is_empty() {
                current = part;
                current_units = units;
            }
            continue;
        }
        let separator = usize::from(!current.is_empty());
        if current_units + separator + word_units > limit && !current.is_empty() {
            chunks.push(std::mem::take(&mut current));
            current_units = 0;
        }
        if !current.is_empty() {
            current.push(' ');
            current_units += 1;
        }
        current.push_str(word);
        current_units += word_units;
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Requête d'envoi OSC mise en file pour respecter la limite de débit.
struct OscRequest {
    text: String,
    max_chars: usize,
    interval: Duration,
}

/// File d'envoi du chatbox VRChat, vidée par un thread dédié.
struct OscState {
    tx: Mutex<mpsc::Sender<OscRequest>>,
}

impl OscState {
    fn new() -> Self {
        let (tx, rx) = mpsc::channel::<OscRequest>();
        thread::spawn(move || osc_worker(rx));
        Self { tx: Mutex::new(tx) }
    }
}

/// Ajoute une chaîne OSC (terminée par un octet nul, alignée sur 4 octets).
fn push_osc_string(packet: &mut Vec<u8>, value: &str) {
    packet.extend_from_slice(value.as_bytes());
    packet.push(0);
    while packet.len() % 4 != 0 {
        packet.push(0);
    }
}

/// Envoie un paquet OSC `/chatbox/input` (immédiat, sans son).
fn send_osc_packet(text: &str) -> Result<(), String> {
    // /chatbox/input, chaîne, booléen immédiat (T), booléen son (F).
    let mut packet = Vec::new();
    push_osc_string(&mut packet, "/chatbox/input");
    push_osc_string(&mut packet, ",sTF");
    push_osc_string(&mut packet, text);

    let socket = std::net::UdpSocket::bind("127.0.0.1:0")
        .map_err(|err| format!("Cannot open an OSC socket: {err}"))?;
    socket
        .send_to(&packet, "127.0.0.1:9000")
        .map_err(|err| format!("Cannot send OSC to VRChat: {err}"))?;
    Ok(())
}

/// Thread d'envoi : découpe les textes longs et espace les messages pour ne
/// jamais dépasser les limites du chatbox VRChat (5 messages par 5 secondes).
fn osc_worker(rx: Receiver<OscRequest>) {
    let mut last_sent: Option<Instant> = None;
    let mut sent_times: VecDeque<Instant> = VecDeque::new();

    while let Ok(request) = rx.recv() {
        for chunk in split_chatbox_text(&request.text, request.max_chars) {
            if let Some(last) = last_sent {
                let wait = request.interval.saturating_sub(last.elapsed());
                if !wait.is_zero() {
                    thread::sleep(wait);
                }
            }
            loop {
                let now = Instant::now();
                while sent_times
                    .front()
                    .is_some_and(|sent| now.duration_since(*sent) >= VRCHAT_CHATBOX_WINDOW)
                {
                    sent_times.pop_front();
                }
                if sent_times.len() < VRCHAT_CHATBOX_MAX_PER_WINDOW {
                    break;
                }
                if let Some(oldest) = sent_times.front().copied() {
                    let wait = VRCHAT_CHATBOX_WINDOW.saturating_sub(oldest.elapsed());
                    thread::sleep(wait + Duration::from_millis(10));
                }
            }
            if let Err(err) = send_osc_packet(&chunk) {
                eprintln!("[brume] OSC send failed: {err}");
            }
            let now = Instant::now();
            sent_times.push_back(now);
            last_sent = Some(now);
        }
    }
}

/// Met `text` en file pour le chatbox VRChat par OSC (UDP local, port 9000).
/// Le texte est découpé selon `max_chars` (144 au plus) et envoyé avec au
/// moins `interval_ms` entre deux messages ; la file respecte aussi la limite
/// de 5 messages par 5 secondes.
#[tauri::command]
fn send_osc_chatbox(
    state: State<'_, OscState>,
    text: String,
    max_chars: Option<u32>,
    interval_ms: Option<u32>,
) -> Result<(), String> {
    let normalized = normalize_chatbox_text(&text);
    if normalized.is_empty() {
        return Ok(());
    }
    let max_chars = max_chars
        .map(|value| value as usize)
        .unwrap_or(VRCHAT_CHATBOX_MAX_CHARS)
        .clamp(16, VRCHAT_CHATBOX_MAX_CHARS);
    let interval = Duration::from_millis(
        interval_ms
            .map(|value| value as u64)
            .unwrap_or(1_500)
            .clamp(1_000, 10_000),
    );
    let tx = state
        .tx
        .lock()
        .map_err(|_| "OSC state is locked".to_string())?;
    tx.send(OscRequest {
        text: normalized,
        max_chars,
        interval,
    })
    .map_err(|_| "Cannot queue the OSC message.".to_string())?;
    Ok(())
}

/// Traduit `text` de la langue `from` vers la langue `to` avec le modèle
/// choisi. Le moteur `llama-server` est démarré au premier appel ou dès le
/// choix du modèle et du périphérique, puis gardé en mémoire ; il est relancé
/// si le modèle ou le périphérique change.
#[tauri::command(async)]
fn translate_text(
    app: AppHandle,
    state: State<'_, TranslationState>,
    model_id: String,
    device: String,
    text: String,
    from: String,
    to: String,
) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("There is no text to translate.".to_string());
    }

    let device = if device == "gpu" { "gpu" } else { "cpu" };
    let mut guard = ensure_translation_server(&app, &state, &model_id, device)?;
    let (outcome, dead) = {
        let server = guard
            .as_mut()
            .ok_or_else(|| "The translation engine is not running.".to_string())?;
        let outcome = translate_with_server(server, text, from.trim(), to.trim());
        let dead = outcome.is_err() && server.is_dead();
        (outcome, dead)
    };
    if dead {
        guard.take();
        if let Err(message) = &outcome {
            emit_model_load(
                &app,
                "translation",
                "error",
                &model_id,
                device,
                Some(message.clone()),
            );
        }
    }
    outcome
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(AudioState::default())
        .manage(OscState::new())
        .manage(ModelState::default())
        .manage(TranscriptionState::default())
        .manage(TranslationState::default())
        .manage(CudaState::default())
        .setup(|app| {
            cuda_startup_cleanup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_audio_devices,
            start_mic,
            stop_mic,
            start_headphones,
            stop_headphones,
            play_test_tone,
            sherpa_version,
            cuda_status,
            install_cuda,
            remove_cuda,
            hardware_info,
            preload_transcription,
            model_load_status,
            unload_transcription,
            list_installed_models,
            install_model,
            uninstall_model,
            preload_translation,
            unload_translation,
            translate_text,
            send_osc_chatbox
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<TranslationState>() {
                state.stop();
            }
        }
    });
}
