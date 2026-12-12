/** @jsxImportSource preact */

const paths = {
  overview:
    "M12 6Q8 3 2 4l.5 14Q8 17 12 20q4-3 10-2l-.5-14Q16 3 12 6l.2 14M5 8l4 1m-4 3 3 1m7-4 4-1m-4 5 3-1",
  metrics: "M3 3q-1 8 0 17l19-.5M5 15l5-7 4 5 6-9m-14 12 4-6",
  sleep:
    "M17 18C6 19 5 8 10 3-1 5 0 21 11 21q4 0 6-3M17 2q0 5-4 5 4 0 4 4 0-4 4-4-4 0-4-5m3 10v3m-1.5-1.5h3",
  workouts: "M3 8q4 4 7-3l6 7q7 1 6 6-8 2-20 0L3 8Zm0 7q7 2 18 0m-9-7-2 2m5 0-2 2",
  imports: "M6 2l15 2-2 14-15-2zM3 7 1 20l15 2M9 7l8 1m-9 3 6 1",
  energy: "M12 2c2 7-5 6-3 12-2-1-3-3-3-5-6 13 12 18 13 5 0-5-4-9-7-12Zm-1 18q-2-3 3-7l1 6",
  exercise: "M6 5q7-5 13 2t-2 13C6 26-3 12 6 5Zm6 1v7l5 1M9 1h6",
  stand: "M10 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM4 8q8 3 16 0m-8 2v5l-4 7m4-7 4 7",
  steps: "M5 14C-1 2 11 0 9 13Zm0 3 4-1q1 7-4 4ZM15 10C13-2 25 0 19 11Zm0 3 4 1q-1 6-4 3Z",
  distance: "M3 17q1-9 6-8t6 5 6-8M2 19l2-4 2 4zm17-15 2-2 2 2-2 2z",
  tick: "M2 12l6 7Q14 8 22 3M8 20l8-10",
  refresh: "M20 11a8 8 0 0 0-14.5-4.5L4 8m0-4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16m0 4v-4h-4",
  logout: "M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10",
};

export function Icon({
  name,
  class: className = "size-4",
}: {
  name: keyof typeof paths;
  class?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={`shrink-0 ${className}`}
    >
      <path d={paths[name]} />
    </svg>
  );
}
