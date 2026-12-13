import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

const WORKOUT_COMPLETE_CHIME_URL =
  'https://r2-pub.rork.com/generated-audio/q7fskfcpqy3eg5isjew63/8b94af0e-6724-4ae0-990f-8d7db1338af3.mp3';

/**
 * Plays a short celebratory chime (e.g. when a workout is completed).
 * Fails silently — audio is a nice-to-have, never blocking.
 */
export async function playCompletionChime(): Promise<void> {
  try {
    await setAudioModeAsync({ playsInSilentMode: true });
    const player = createAudioPlayer(WORKOUT_COMPLETE_CHIME_URL);
    player.volume = 0.8;
    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (status.didJustFinish) {
        subscription.remove();
        player.remove();
      }
    });
    player.play();
  } catch (error) {
    console.log('[Sound] Could not play completion chime:', error);
  }
}
