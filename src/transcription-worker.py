"""One queue worker: recognize every input, release ASR, then align with WhisperX."""
import argparse
import gc
import json
import os
import re
from pathlib import Path
import sys
import time


def reply(command, **values):
    print('[CapsResult] ' + json.dumps({'commandId': command['commandId'], **values}), flush=True)


def progress(index, phase, percent):
    print('[CapsProgress] ' + json.dumps({'fileIndex': index, 'phase': phase, 'percent': percent}), flush=True)


def write_words(result, destination):
    def stamp(seconds):
        millis = max(0, round(seconds * 1000))
        hours, millis = divmod(millis, 3600000)
        minutes, millis = divmod(millis, 60000)
        seconds, millis = divmod(millis, 1000)
        return f'{hours:02}:{minutes:02}:{seconds:02},{millis:03}'
    rows = []
    words = result.get('word_segments', [])
    if not words:
        raise RuntimeError('WhisperX did not detect speech to caption.')
    for word in words:
        text = word.get('word', '').strip()
        if not text:
            continue
        if word.get('start') is None or word.get('end') is None or word['end'] <= word['start']:
            raise RuntimeError(f'Could not align the word {text!r}. Correct the transcript or try another WhisperX model.')
        rows.append(f'{len(rows)+1}\n{stamp(word["start"])} --> {stamp(word["end"])}\n{text}\n')
    destination.write_text('\n'.join(rows), encoding='utf-8')


def _assign_kill_on_close_job():
    if os.name != 'nt':
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ('PerProcessUserTimeLimit', ctypes.c_int64),
                ('PerJobUserTimeLimit', ctypes.c_int64),
                ('LimitFlags', wintypes.DWORD),
                ('MinimumWorkingSetSize', ctypes.c_size_t),
                ('MaximumWorkingSetSize', ctypes.c_size_t),
                ('ActiveProcessLimit', wintypes.DWORD),
                ('Affinity', ctypes.c_size_t),
                ('PriorityClass', wintypes.DWORD),
                ('SchedulingClass', wintypes.DWORD),
            ]

        class IO_COUNTERS(ctypes.Structure):
            _fields_ = [(name, ctypes.c_uint64) for name in (
                'ReadOperationCount', 'WriteOperationCount', 'OtherOperationCount',
                'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount'
            )]

        class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ('BasicLimitInformation', JOBOBJECT_BASIC_LIMIT_INFORMATION),
                ('IoInfo', IO_COUNTERS),
                ('ProcessMemoryLimit', ctypes.c_size_t),
                ('JobMemoryLimit', ctypes.c_size_t),
                ('PeakProcessMemoryUsed', ctypes.c_size_t),
                ('PeakJobMemoryUsed', ctypes.c_size_t),
            ]

        kernel32 = ctypes.windll.kernel32
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        job = kernel32.CreateJobObjectW(None, None)
        if not job:
            return None
        info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel32.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):
            kernel32.CloseHandle(job)
            return None
        if not kernel32.AssignProcessToJobObject(job, kernel32.GetCurrentProcess()):
            kernel32.CloseHandle(job)
            return None
        return job
    except Exception:
        return None


class QueueWorker:
    def __init__(self, args):
        self.job_handle = _assign_kill_on_close_job()
        import torch
        self.torch = torch
        torch.backends.cuda.matmul.allow_tf32 = False
        torch.backends.cudnn.allow_tf32 = False
        self.args = args
        if args.device == 'cpu' and getattr(args, 'cpu_threads', 0):
            torch.set_num_threads(args.cpu_threads)
            torch.set_num_interop_threads(1)
            if os.name == 'nt':
                import ctypes
                ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)

        self.handles = []
        if os.name == 'nt':
            self.handles.append(os.add_dll_directory(os.environ['CAPS_FFMPEG_DIRECTORY']))
        self.cuda = False
        self._device_initialized = (args.device == 'cpu')
        self.device = 'cpu' if args.device == 'cpu' else 'pending'
        self.model = self.selection = None
        self.imported = False
        self.transcripts = []

    def ensure_device(self):
        if self._device_initialized:
            return
        self._device_initialized = True
        self.cuda = self.args.device != 'cpu' and self.torch.cuda.is_available()
        if self.args.device == 'cuda' and not self.cuda:
            raise RuntimeError('CUDA_UNAVAILABLE: PyTorch cannot use CUDA.')
        if self.cuda:
            if self.args.device_index >= self.torch.cuda.device_count():
                raise RuntimeError('CUDA_UNAVAILABLE: The selected GPU does not exist.')
            self.torch.cuda.set_device(self.args.device_index)
        self.device = f'cuda:{self.args.device_index}' if self.cuda else 'cpu'


    def release(self):
        self.model = self.selection = None
        gc.collect()
        if self.cuda:
            self.torch.cuda.empty_cache()

    def ensure_imports(self):
        if self.imported:
            return
        started = time.perf_counter()
        import whisperx.asr  # noqa: F401
        import whisperx.alignment  # noqa: F401
        self.imported = True
        if os.environ.get('CAPS_DEBUG_TIMING') == '1':
            print('[CapsTiming] ' + json.dumps({'stage': 'whisperx-imports',
                'seconds': time.perf_counter() - started, 'device': self.device}), file=sys.stderr, flush=True)

    def warmup(self, command):
        self.ensure_imports()
        reply(command, warmed=True, device=self.device)

    def load(self, selection, file_index=None):
        self.ensure_device()
        if self.selection == selection:
            return
        self.release()
        if not self.imported and file_index is not None:
            progress(file_index, 'starting-engine', 0)
        self.ensure_imports()
        if file_index is not None:
            progress(file_index, 'loading-model', 0)
        started = time.perf_counter()
        import whisperx
        self.model = whisperx.load_model(selection, 'cuda' if self.cuda else 'cpu',
            device_index=self.args.device_index, language='en', compute_type=(
                'float16' if self.cuda else 'int8') if self.args.compute_type == 'default' else self.args.compute_type,
            local_files_only=True)
        self.selection = selection
        if os.environ.get('CAPS_DEBUG_TIMING') == '1':
            print('[CapsTiming] ' + json.dumps({'stage': 'recognition-model-load',
                'seconds': time.perf_counter() - started, 'device': self.device}), file=sys.stderr, flush=True)

    def reset(self, command):
        self.release()
        self.transcripts.clear()
        for subtitle in Path(self.args.output_dir).glob('*.srt'):
            subtitle.unlink()
        reply(command)

    def transcribe(self, command):
        from whisperx.audio import load_audio
        index = command['fileIndex']
        started = time.perf_counter()
        try:
            self.load(command['model'], file_index=index)
        except RuntimeError as error:
            if not (self.cuda and self.args.device == 'auto' and command.get('cpuFallbackAllowed', True) and re.search(
                r'CUDA_UNAVAILABLE|not compiled with cuda|cuda (?:is|was) not available|no cuda|no nvidia driver|cuda driver version|(?:cudnn|cublas).*(?:not found|could not|cannot)', str(error), re.I)):
                raise
            self.release()
            self.cuda, self.device = False, 'cpu'
            print('[Caps] CUDA initialization failed; retrying recognition on CPU.', flush=True)
            self.load(command['model'], file_index=index)
        emit = progress
        emit(index, 'transcribing', 0)
        audio = load_audio(command['path'])
        # Keep memory budgets predictable across both supported models.
        result = self.model.transcribe(audio, batch_size=1,
            progress_callback=lambda fraction: emit(index, 'transcribing', fraction * .7))
        segments = result['segments']
        self.transcripts.append({**command, 'segments': segments})
        emit(index, 'awaiting-alignment', 70)
        reply(command)

    def align(self, command):
        # No recognition model remains resident when the alignment model loads.
        self.ensure_device()
        self.release()
        import whisperx
        from whisperx.audio import load_audio
        emit = progress
        aligned = []
        if self.transcripts:
            def run_align_pass():
                pass_aligned = []
                started = time.perf_counter()
                model, metadata = whisperx.load_align_model(language_code='en', device=self.device,
                    model_dir=self.args.alignment_dir, model_cache_only=True)
                if os.environ.get('CAPS_DEBUG_TIMING') == '1':
                    print('[CapsTiming] ' + json.dumps({'stage': 'alignment-model-load',
                        'seconds': time.perf_counter() - started, 'device': self.device}), file=sys.stderr, flush=True)
                try:
                    for item in self.transcripts:
                        started = time.perf_counter()
                        index = item['fileIndex']
                        emit(index, 'aligning', 70)
                        result = whisperx.align(item['segments'], model, metadata, load_audio(item['path']), self.device,
                            interpolate_method='linear', progress_callback=lambda fraction, index=index: emit(index, 'aligning', 70 + .25 * fraction))
                        # The stable file index prevents collisions between identical input stems.
                        destination = Path(self.args.output_dir) / f'{index}.srt'
                        write_words(result, destination)
                        pass_aligned.append({'fileIndex': index, 'srtPath': str(destination), **({'seconds': time.perf_counter() - started} if command.get('metrics') else {})})
                        emit(index, 'finishing', 95)
                finally:
                    del model
                return pass_aligned

            try:
                aligned = run_align_pass()
            except RuntimeError as error:
                if not (self.cuda and self.args.device == 'auto' and command.get('cpuFallbackAllowed', True) and re.search(
                    r'CUDA_UNAVAILABLE|out of memory|out_of_memory|cublas|cudnn|cuda.*(?:error|failed|unavailable|driver)', str(error), re.I)):
                    raise
                self.release()
                self.cuda, self.device = False, 'cpu'
                print('[Caps] CUDA alignment failed; retrying alignment on CPU with existing transcripts.', flush=True)
                aligned = run_align_pass()
        reply(command, aligned=aligned)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--alignment_dir', required=True)
    parser.add_argument('--output_dir', required=True)
    parser.add_argument('--device', choices=['cpu', 'cuda', 'auto'], default='auto')
    parser.add_argument('--device_index', type=int, default=0)
    parser.add_argument('--compute_type', default='default')
    parser.add_argument('--cpu_threads', type=int, default=0)
    started = time.perf_counter()
    worker = QueueWorker(parser.parse_args())
    if os.environ.get('CAPS_DEBUG_TIMING') == '1':
        print('[CapsTiming] ' + json.dumps({'stage': 'python-runtime-init',
            'seconds': time.perf_counter() - started, 'device': getattr(worker, 'device', 'unknown')}), file=sys.stderr, flush=True)
    try:
        # Node writes UTF-8; Windows text stdin may default to a legacy code page.
        for line in sys.stdin.buffer:
            command = json.loads(line.decode('utf-8'))
            if command['action'] == 'transcribe':
                worker.transcribe(command)
            elif command['action'] == 'warmup':
                worker.warmup(command)
            elif command['action'] == 'align':
                worker.align(command)
            elif command['action'] == 'release':
                worker.release()
                reply(command)
            elif command['action'] == 'reset':
                worker.reset(command)
            elif command['action'] == 'close':
                break
            else:
                raise ValueError('Unknown queue command')
    finally:
        worker.release()


if __name__ == '__main__':
    main()
