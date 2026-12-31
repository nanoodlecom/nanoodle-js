/** What --help prints, and the short form that follows a usage error. */
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_CONCURRENCY } from "../src/engine.mjs";
import { MAX_TIMEOUT_MS } from "./args.mjs";

export const USAGE = `usage:
  nanoodle run <graph.json|share-url> [--input k=v]... [--set k=v]... [--out dir] [--json] [flags]
  nanoodle inspect <graph.json|share-url> [--json] [--catalog file]
  nanoodle init [path]
  nanoodle --help | --version`;

const DOCS = fileURLToPath(new URL("../docs", import.meta.url));

export const HELP = `nanoodle — run nanoodle.com visual AI workflows from the terminal

${USAGE}

commands:
  run       execute a workflow (local steps are free, provider calls can cost money)
  inspect   show inputs, outputs and settings without running models. Short links need a connection
  init      write the starter graph (text → LLM prompt-writer → image) to path (default ./noodle-graph.json)

what to run:
  --input k=v   set a workflow input ("Text=hello", "n2.system=@notes.txt"). @path reads a file:
                text for a text input, the bytes for a picture, sound, video or 3D input.
                To send text that starts with @, double it: "Text=@@home" is the text @home
  --set k=v     override a setting ("n3.sep=, ", "n3.size=2k"). @path and @@ work here too
  --catalog file
                a saved model list, so that a step uses what its model supports, such as resolution,
                duration and reference images. Either a saved /api/v1/video-models response, or the lists
                you have as { "chat": [...], "image": [...], "video": [...], "audio": [...], "model3d": [...],
                "decision": [...] }
  --video-models file   the same as --catalog

results:
  --out dir     folder for images, sprite videos and all extracted frames (default ./noodle-out).
                A folder that cannot be written is reported before anything is paid for
  --save-step ID  keep this step’s result under --out, even if another step uses it
                (repeat for more steps. Find IDs under Nodes in inspect)
  --json        no progress lines on stderr. run always prints one JSON report on stdout;
                inspect prints JSON only with this flag

account:
  --api-key K   NanoGPT API key (--key is the same)
  --env-file p  read NANOGPT_API_KEY from a .env-style file
                The first of --api-key, --env-file and the NANOGPT_API_KEY variable counts
                Use nanoodle -- run or nanoodle -- inspect so only Nanoodle reads the file
  --base-url U  API address (default NANOGPT_BASE_URL, then https://nano-gpt.com)
  --pay         accountless run — no API key or account: each paid call prints a Nano (XNO)
                invoice as a scannable QR + nano: URI on stderr and waits for the deposit
                (x402; ignores any configured key; self-custody wallet does the send)

limits:
  --timeout-ms N  stop the run and its media downloads after N milliseconds
                (0 is no limit, the default; at most ${MAX_TIMEOUT_MS}). --timeout is the same
  --submit-timeout-ms N  how long one paid request may take to answer (default 1800000, 0 is no limit).
                It may still be billed after that
  --max-concurrency N  steps that work at the same time (default ${DEFAULT_MAX_CONCURRENCY})
  --poll-interval-ms N  wait between two status checks of a video, 3D or audio job

Every flag can also be written as --flag=value.

examples:
  # Free. Download https://nanoodle.com/guide/greeting.json, then try the saved file.
  nanoodle inspect greeting.json
  nanoodle run greeting.json --input "n2.text=reader!"

  # Free. Create a poster workflow in an empty folder and check its inputs.
  nanoodle init && nanoodle inspect noodle-graph.json

  # Paid. With NANOGPT_API_KEY set, the starter calls a text model and an image model.
  nanoodle run noodle-graph.json --input Text="a cozy ramen shop on a rainy night"

  # Paid. Read your instructions from style.txt, choose a size and save the image.
  nanoodle run noodle-graph.json --input n2.system=@style.txt --set n3.size=2k --out ./renders

  # Paid. To use a Nano invoice, review the amount and destination in your wallet.
  nanoodle run noodle-graph.json --input Text="a paper dragon" --pay

To inspect a full share link in Bash, type read -r link, paste the link on the next
line, then run nanoodle inspect "$link". Links such as https://nanoodle.com/#g=
need the entire value after the equals sign. Full #g=, #j= and #a= links decode
locally. Short links need a lookup. For #library=, #field= and #example=, open
the link in the editor and use Save to get the JSON file.

Exit codes: 0 success, 1 the run or the graph failed, 2 wrong usage, 130 stopped with Ctrl-C or a signal
(finished outputs and job ids are still reported; a second Ctrl-C quits at once).
Docs: ${DOCS} and https://github.com/nanoodlecom/nanoodle-js#readme`;
