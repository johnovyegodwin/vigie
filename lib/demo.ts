// Real past days, replayed from NASA's archive and recorded weather, used for the demo.
// Nothing here is simulated: each date is re-run through the same agents as live mode.
// Chosen by scanning the recorded weather of two dry seasons around Abuja for the highest
// fire danger, then replaying the most dangerous days through the agents.
export const DEMO_DAYS: { date: string; label: string }[] = [
  { date: "2025-02-11", label: "11 Feb 2025 · fires toward Bwari" },
  { date: "2026-02-16", label: "16 Feb 2026 · Harmattan" },
];
