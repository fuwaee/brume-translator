import { invoke } from "@tauri-apps/api/core";

export type OscChatboxOptions = {
  /** Longueur maximale d'un message (VRChat : 144 caractères). */
  maxChars?: number;
  /** Délai minimal entre deux messages en millisecondes. */
  intervalMs?: number;
};

/**
 * Envoie un texte au chatbox de VRChat via OSC (UDP local, port 9000).
 * Le backend découpe les textes trop longs et respecte la limite de débit.
 */
export function invokeSendOscChatbox(
  text: string,
  options?: OscChatboxOptions
): Promise<void> {
  return invoke("send_osc_chatbox", {
    text,
    maxChars: options?.maxChars ?? null,
    intervalMs: options?.intervalMs ?? null,
  });
}
