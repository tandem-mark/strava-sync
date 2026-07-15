export function formatDistance(meters: number): string {
  return (meters / 1000).toFixed(2) + " km";
}

export function formatPace(movingTimeSeconds: number, distanceMeters: number): string {
  if (distanceMeters === 0) return "0:00/km";
  
  const km = distanceMeters / 1000;
  const minutesPerKm = (movingTimeSeconds / 60) / km;
  
  const mins = Math.floor(minutesPerKm);
  const secs = Math.round((minutesPerKm - mins) * 60);
  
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
