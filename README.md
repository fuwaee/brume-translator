# Brume

Real-time voice translation for VRChat. Brume captures your microphone (or what comes out of your headphones), transcribes speech locally with sherpa-onnx, translates it with a local llama.cpp model, and can send your translations to the VRChat chatbox over OSC.

Everything runs locally: no account, no cloud service.

## Download

Windows installer: see the [Releases page](https://github.com/fuwaee/brume-translator/releases/latest). Download `Brume_0.1.0_x64-setup.exe` and run it. The installer includes the CPU-only version; CUDA can be added later from the app.

## Tech stack

- **Front end:** React 19, TypeScript, Vite 6, Tailwind CSS v4
- **UI components:** shadcn/ui (Button, Select), Radix Dialog, Lucide icons, Geist fonts
- **Desktop shell:** Tauri v2 (Rust)
- **Speech-to-text:** sherpa-onnx (59 models, CPU or NVIDIA CUDA)
- **Translation:** llama.cpp (34 GGUF models, CPU or NVIDIA CUDA)
- **Theme:** black and white
- **Interface languages:** English, French, Spanish, German, Italian, Portuguese, Russian, Japanese, Korean, Simplified Chinese, Turkish, Polish

## Features

- **Plume setup assistant** on first launch: audio devices, noise filter, CPU or graphics card, priority and text mode, languages, model selection, then model download.
- **Model library** with filters (language, language count, writing system, CPU/GPU, RAM/VRAM, precision, streaming or sentence mode). Installed models are listed first.
- **Light CPU-only base** and an optional **CUDA package** that adds NVIDIA GPU support. You can install it or remove it at any time from the assistant or from Options.
- **Live transcript** with separate "Them" and "You" sides, plus automatic translation of every new message.
- **OSC chatbox output** for VRChat (`127.0.0.1:9000`, `/chatbox/input`).
- **Microphone and headphones loopback capture** (WASAPI on Windows), noise threshold, and output test tone.
- **All settings are stored locally**; models and the CUDA package are stored in the app data folder.

## How the CPU and CUDA versions work

The app installed by the setup `.exe` is the CPU-only version. It already contains everything needed to run speech-to-text and translation on the processor, but no NVIDIA runtime.

If you select the graphics card in the Plume assistant (or in Options), Brume offers to install the CUDA package. The package is downloaded once from official sources, stored in the app data folder and copied next to the app executable where ONNX Runtime expects its CUDA provider. Switching back to **CPU only** removes the CUDA files and returns to the small CPU-only install.

The CUDA package requires Windows, an NVIDIA graphics card and a recent NVIDIA driver. Approximate disk usage without models:

| Item | Size |
|---|---|
| Installer `.exe` | ~80–120 MB |
| Installed app, CPU only | ~200–300 MB |
| CUDA package | ~3.5–4 GB |
| Free space recommended while installing CUDA | ~8 GB |

## Requirements (Windows)

- Windows 10 or 11 (x64)
- Node.js 20 or newer
- Rust via [rustup](https://rustup.rs) with the `x86_64-pc-windows-msvc` target
- Visual Studio Build Tools with the **Desktop development with C++** workload
- WebView2 (included in Windows 10 and 11)
- Internet access for the first build (about 600 MB of native CPU libraries) and to download models
- `tar.exe` from Windows (`C:\Windows\System32\tar.exe`) to unpack the sherpa-onnx archive

For GPU (CUDA): an NVIDIA graphics card with a recent driver (CUDA 12.8 or newer; llama.cpp CUDA 12.4 requires driver 551.61 or newer). CPU mode works without an NVIDIA card.

Install the Build Tools from a terminal:

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Or use the installer: https://visualstudio.microsoft.com/visual-cpp-build-tools/ and check **Desktop development with C++**.

## Getting started

```bash
# 1. Install dependencies
npm install

# 2. Run the desktop app in development
npm run tauri dev
```

On first run, `scripts/setup-runtime.mjs` downloads the CPU runtime (sherpa-onnx core DLLs, the ONNX Runtime import library and llama.cpp CPU binaries) into `src-tauri/native/`, which is ignored by git. The CUDA package is not downloaded at build time.

Browser-only preview (no Rust, no audio, no local models):

```bash
npm run dev
# then open http://localhost:1420
```

## Build the Windows installer

```bash
npm run tauri build
```

This produces a single NSIS installer:

`src-tauri/target/release/bundle/nsis/Brume_0.1.0_x64-setup.exe`

The installer is per-user (no administrator rights needed), installs to `%LOCALAPPDATA%\Brume`, creates Desktop and Start Menu shortcuts, and shows a language selector (French, English, Spanish, German, Italian, Portuguese, Russian, Japanese, Korean, Simplified Chinese, Turkish).

Other scripts:

```bash
npm run setup:runtime   # download or repair the CPU runtime only
npm run icons           # regenerate app icons from logo.png / icon.ico
```

## Native libraries and models

- `scripts/setup-runtime.mjs` downloads the sherpa-onnx v2.0.4 CUDA-capable archive (only the CPU-capable core DLLs are kept), the ONNX Runtime import library, and llama.cpp `b13394` CPU binaries. Files are verified with SHA-256 and placed in the git-ignored `src-tauri/native/` folder.
- The optional CUDA package is installed at runtime by Brume from:
  - the official sherpa-onnx Windows CUDA archive (ONNX Runtime CUDA provider),
  - the official llama.cpp CUDA 12.4 and CUDA runtime archives,
  - NVIDIA runtime wheels from PyPI (CUDA runtime, cuBLAS, cuFFT, cuRAND, cuDNN 9, NVRTC, nvJitLink).
- Speech-to-text models (59) and translation models (34) are downloaded on demand from the official sherpa-onnx releases and Hugging Face into the app data folder. Each model keeps its own license, shown in the library.

## Project structure

```
src/
  App.tsx                     Main screen (state, transcription, translation)
  main.tsx                    React entry point
  index.css                   Black-and-white theme (Tailwind v4)
  components/
    control-bar.tsx           Top bar (OSC, languages, Mic, Headphones, Translate, options)
    transcript-panel.tsx      Chronological message feed
    compose-bar.tsx           Text input, mic level meter, model status
    onboarding.tsx            Plume first-run assistant
    plume.tsx                 Plume mascot
    model-library.tsx         Full-window model library
    settings-sheet.tsx        Options drawer
    cuda-package.tsx          CPU only / CPU + CUDA switch
    language-picker.tsx       Compact language selector
    waveform.tsx              Audio level bars
    window-controls.tsx       Custom window buttons
    ui/                       shadcn/ui primitives
  hooks/                      Audio devices, mic, headphones, models, CUDA runtime, i18n
  lib/
    audio.ts                  Tauri calls for audio, GPU state and STT preload
    models.ts                 STT model catalog
    translation-models.ts     Translation model catalog
    model-filters.ts          Library filters
    i18n/                     12 interface language dictionaries
    recommend-models.ts       Model recommendation for the assistant
    stt-models.ts             STT device options
    osc.ts                    VRChat chatbox over OSC
    hardware.ts               Hardware detection calls
    cuda.ts                   Localized CUDA status labels
src-tauri/
  src/lib.rs                  Rust backend: audio, sherpa-onnx, llama.cpp, model and CUDA management
  tauri.conf.json             Tauri config (window, resources, NSIS installer)
  capabilities/default.json   Tauri permissions
  .cargo/config.toml          sherpa-onnx library path
  icons/                      App icons
scripts/
  setup-runtime.mjs           Download the CPU-only native runtime at build time
  gen-icon.mjs                Copy logo.png / icon.ico into src-tauri/icons
```

## Notes

- **Frameless window:** the minimize, maximize and close buttons are in the top bar; dragging the top bar moves the window and double-clicking a free area maximizes or restores it.
- **Speech-to-text:** audio is mixed to mono 16 kHz. Offline models split speech into sentences (about 700 ms of silence, 20 s maximum); streaming models show partial text while you speak. The selected interface language is passed to models that support it (Whisper, Cohere, Canary, Nemotron 3.5).
- **Microphone / Headphones:** "Mic" transcribes your voice into "You" messages on the right; "Headphones" captures the selected playback device (WASAPI loopback on Windows) and transcribes other people into "Them" messages on the left.
- **Translation:** when **Translate** is on and a translation model is installed, every new message is translated automatically (to "Translate to" for your messages, to the source language for other people's messages). Changing the model or device reloads the engine immediately and shows Loading…, Loaded or Failed.
- **OSC:** when OSC is on, every translated "You" message is sent to the VRChat chatbox (`/chatbox/input`, immediate display, no sound). Original text is never sent; messages are cut at 144 characters. Enable OSC in VRChat settings.
- **Options:** model selection and device per engine, model libraries, audio devices, noise filter and threshold, interface language, reset.

## License

Brume is released under the [MIT License](LICENSE.md).

You may use, copy, modify, fork, distribute and sell copies of the software, provided the copyright notice and this permission notice are included in all copies. The software comes without warranty.

Third-party components (sherpa-onnx, llama.cpp, ONNX Runtime, NVIDIA runtime, models) keep their own licenses; downloaded model licenses are listed in the model library.
