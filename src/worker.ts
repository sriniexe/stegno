import { encode, decode, type EncodeOptions } from "./container.ts";
import type { Session, Bytes } from "./keys.ts";
import type { Progress } from "./archive.ts";
export type Job =
  | { session: Session; op: "encode"; options: EncodeOptions }
  | { session: Session; op: "decode"; files: File[] };
export type Message =
  | { type: "progress"; label: string; done: number; total: number }
  | { type: "chunk"; name: string; data: Bytes | Blob }
  | { type: "error"; msg: string }
  | { type: "done"; count: number; total: number; dimensions?: string };
const send = (message: Message, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });
const progress: Progress = (label, done, total) =>
  send({ type: "progress", label, done, total });
let ack: (() => void) | undefined;
function output(name: string, data: Bytes | Blob) {
  return new Promise<void>((resolve) => {
    ack = resolve;
    send(
      { type: "chunk", name, data },
      data instanceof Blob ? [] : [data.buffer],
    );
  });
}
self.onmessage = async ({ data }: MessageEvent<Job | "ack">) => {
  if (data === "ack") {
    ack?.();
    ack = undefined;
    return;
  }
  try {
    const result =
      data.op === "encode"
        ? await encode(data.options, data.session, output, progress)
        : await decode(
            data.files,
            data.session,
            (b) => output("restored.zip", b),
            progress,
          );
    send({ type: "done", ...result });
  } catch (e) {
    send({
      type: "error",
      msg:
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Verification or conversion failed. Check your key, files and container parts.",
    });
  }
};
