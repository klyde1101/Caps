import { readFile } from 'node:fs/promises';
import { CaptionJobError, ERROR_CODES, cancelledError } from './errors.js';

export { defaultModel, transcribeMediaBatch } from './whisperx-runner.js';

export async function readAlignedSrt(result, signal) {
  if (signal?.aborted) throw cancelledError(signal.reason);
  if (typeof result?.srtPath === 'string') {
    try {
      return await readFile(result.srtPath, { encoding: 'utf8', signal });
    } catch (error) {
      if (signal?.aborted) throw cancelledError(signal.reason);
      throw new CaptionJobError(ERROR_CODES.TRANSCRIPTION_FAILED, 'Could not read the aligned SRT. ' + error.message, { cause: error });
    }
  }
  if (typeof result?.srt === 'string') return result.srt;
  throw new CaptionJobError(ERROR_CODES.TRANSCRIPTION_FAILED, 'The transcription engine did not return an aligned SRT for every media file.');
}
