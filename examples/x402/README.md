# Pay for a model request in Nano with JavaScript

[NanoGPT's x402 option](https://nano-gpt.com/x402) allows an individual
request to return an invoice. The CLI can show a QR code and invoice URI.
You decide whether to authorize the payment from your wallet.

## A free first run

Use a [supported Node.js version](../../package.json) and the `nanoodle` package.
Run these examples from the repository root. Download
[greeting.json](https://nanoodle.com/guide/greeting.json) into that folder.
This file has only local steps. Use it to check the setup without paying,
connecting a wallet or supplying an API key.

```bash
npx nanoodle inspect greeting.json
npx nanoodle run greeting.json --input "n2.text=reader!" --pay
node examples/x402/pay-with-qr.mjs greeting.json Welcome
node examples/x402/pay-with-wallet.mjs greeting.json Welcome
```

The CLI run prints `Hello, reader!`. Both scripts change the first Text
input to `Welcome` and print `Welcome, world!`. None of these commands
should request an invoice. The [payment tests](../../tests/x402.test.mjs)
exercise the invoice and completion responses locally.

## How the flow works

1. With `--pay` the CLI ignores the configured NanoGPT key. For a model
   call, the client requests an invoice using `x-x402: true`.
2. If the server returns HTTP 402 with a Nano option, the library passes
   the invoice to your `payment` callback. The display examples show the URI.
3. Review the payment ID, destination, amount and expiry. Only authorize
   a payment you intend to make. The supplied scripts never sign a transfer.
4. The client waits for confirmation. The service can return the saved
   result or ask the client to repeat the request with the payment ID.
   An error or timeout alone cannot tell you whether a transfer went through.

For library use, keep the callback separate from your credentials.
In Node.js, set `apiKey: null`. An omitted or `undefined` value
can pick up `NANOGPT_API_KEY` from the environment and charge that account.
The [setup in the README](../../README.md#no-account-at-all-pay-per-run-in-nano-x402)
shows how to load the graph with the key disabled.

## Try the poster workflow

**This example can spend XNO.** Run `npx nanoodle init` in an empty folder.
The starter's `Text` input supplies the idea for a text model. Its prompt
then goes to an image model. Check both model IDs and the current rates.
Each paid request can have its own invoice.

```bash
npx nanoodle inspect noodle-graph.json
npx nanoodle run noodle-graph.json --input Text="a cozy ramen shop on a rainy night" --pay --out ./noodle-out
```

Open the image at the path printed by the CLI. To adapt this example, use
`inspect` to check the input name of your own graph. The two scripts below
expect a public input named `Text` when you give them a second argument.

- [Display the invoice](./pay-with-qr.mjs) prints a QR code and invoice URI
  and waits for the payment. It saves returned media under `noodle-out`.
- [Inspect the callback](./pay-with-wallet.mjs) shows the invoice fields and
  leaves signing to you. Without a payment it will wait until the request
  times out or the invoice expires. It reports media types without saving files.
- [Single chat request](./pay-chat.mjs) makes a live request without
  loading a graph. This can also cost money.

## Invoice shape

The callback receives an invoice with these fields.

| Field | Meaning |
|---|---|
| `scheme` | always `"nano"` |
| `paymentId` | e.g. `pay_…` |
| `payTo` | `nano_…` destination address |
| `amountRaw` | integer raw units as a **string** (1 XNO = 10³⁰ raw) |
| `amount` | human string, e.g. `"0.00018406 XNO"` |
| `amountUsd` | USD estimate (number) or `null` |
| `uri` | ready-to-scan `nano:ADDRESS?amount=RAW` |
| `expiresAt` | epoch **ms** (or `null`) |
| `statusUrl` | poll deposit status |
| `completeUrl` | settle / fetch the stored result |
| `explorerUrl` | block explorer link when present |
| `description` | optional |
| `requestHash` | optional request binding |

The helper functions are `parseNanoInvoice(body, baseUrl)`, `qrTerminal(uri)`, `qrModules(uri)`.

## Before retrying

Inspect `result.payments`, or the CLI's `--json` output, for the original
payment ID and callback status. Check the payment status and your wallet
before authorizing another transfer. A callback can display an invoice
without paying it, or raise an error after the wallet submitted payment.
Keep seeds and private keys outside the workflow, callback arguments and
logs.

## Sibling package

Same examples for Python: [nanoodle-py/examples/x402](https://github.com/nanoodlecom/nanoodle-py/tree/main/examples/x402).
