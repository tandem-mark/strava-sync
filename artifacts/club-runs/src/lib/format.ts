export function formatDistance(meters: number): string {
  return (meters / 1000).toFixed(2) + " km";
}

export function formatPace(movingTimeSeconds: number, distanceMeters: number): string {
  if (distanceMeters === 0) return "0:00/km";
  
  const km = distanceMeters / 1000;
  // Round total seconds first, then split — avoids results like "5:60".
  const totalSecs = Math.round(movingTimeSeconds / km);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  
  return `${mins}:${secs.toString().padStart(2, "0")}/km`;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  
  if (h > 0) {
    return `${h}h ${m}m`;
  }
  return `${m}m ${s}s`;
}

export function formatElevation(meters: number): string {
  return `${Math.round(meters)}m`;
}
