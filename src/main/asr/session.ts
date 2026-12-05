import { VoiceSessionService } from '../../features/voice/session';
import { startVoiceStream, pushVoiceAudio, stopVoiceStream, stopVoiceService } from './service';
export const voiceSessions = new VoiceSessionService({ start: startVoiceStream, push: pushVoiceAudio, stop: stopVoiceStream, reset: stopVoiceService });
