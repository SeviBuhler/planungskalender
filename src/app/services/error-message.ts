// Text to show for a failed call: Supabase errors and Error objects carry a message,
// a thrown text is shown as it is, anything else gets a general text
export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String((error as { message: unknown }).message);
  if (typeof error === 'string' && error) return error;
  return 'Unbekannter Fehler';
}
