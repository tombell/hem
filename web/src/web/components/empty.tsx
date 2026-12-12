/** @jsxImportSource preact */

import { Icon } from "./icons";

export function Empty({
  title,
  text,
  icon = "overview",
}: {
  icon?: "overview" | "sleep" | "workouts" | "imports" | "metrics";
  title: string;
  text: string;
}) {
  return (
    <section class="panel py-12 text-center">
      <Icon name={icon} class="mx-auto size-12 -rotate-6 text-muted" />
      <h2 class="mt-3 font-hand text-3xl font-bold">
        <span class="underline-drawn">{title}</span>
      </h2>
      <p class="mx-auto mt-3 max-w-md subtle">{text}</p>
    </section>
  );
}
