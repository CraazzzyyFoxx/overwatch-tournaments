// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";

import InterfaceSetup from "./cast-setup";
import { OVERWATCH_LINE } from "./settings-file";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const game = ru.cast.panel.setup.game;
const ORIGINAL = '[Render.13]\r\nBroadcastMarginTop = "0.1"\r\nName = "Кастер"\r\n';
const LOWERED = ORIGINAL.replace('"0.1"', '"0.500000"');

/** The file on the caster's disk. */
let disk: Uint8Array<ArrayBuffer>;
const onDisk = () => new TextDecoder().decode(disk);
const put = (text: string) => (disk = new TextEncoder().encode(text));
const handle = {
  name: "Settings_v0.ini",
  getFile: async () => new Blob([disk]),
  requestPermission: vi.fn(),
  createWritable: vi.fn()
};
const picker = vi.fn();

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const button = (name: string) => [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === name);
const status = () => host.querySelector('[role="status"]')?.textContent;
const press = (name: string) => act(async () => button(name)?.click());
const render = () =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
        <InterfaceSetup />
      </NextIntlClientProvider>
    )
  );

beforeEach(() => {
  put(ORIGINAL);
  handle.name = "Settings_v0.ini";
  handle.requestPermission.mockResolvedValue("granted");
  handle.createWritable.mockImplementation(async () => {
    let next = "";
    return {
      write: async (text: string) => void (next = text),
      close: async () => void put(next)
    };
  });
  picker.mockResolvedValue([handle]);
  vi.stubGlobal("isSecureContext", true);
  Object.assign(window, { showOpenFilePicker: picker });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, "showOpenFilePicker");
  Reflect.deleteProperty(window, "obsstudio");
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.clearAllMocks();
});

it("changes the line, says so, and gives the very same file back", async () => {
  await render();
  await press(game.apply);
  expect(onDisk()).toBe(LOWERED);
  expect(status()).toBe(game.status.applied);

  await press(game.restore);
  expect(onDisk()).toBe(ORIGINAL);
  expect(status()).toBe(game.status.restored);
});

it("puts back only the line when the game has changed the file since", async () => {
  await render();
  await press(game.apply);
  put(LOWERED + '[Sound.3]\r\nVolume = "10"\r\n');
  await press(game.restore);
  expect(onDisk()).toBe(ORIGINAL + '[Sound.3]\r\nVolume = "10"\r\n');
});

it("leaves a line somebody has changed since", async () => {
  await render();
  await press(game.apply);
  const changed = LOWERED.replace('"0.500000"', '"0.2"');
  put(changed);
  await press(game.restore);
  expect(onDisk()).toBe(changed);
  expect(status()).toBe(game.status.alreadyRestored);
});

it("does not lose what the game saved while the browser was asking, nor the copy to a write that failed", async () => {
  await render();
  handle.requestPermission.mockImplementationOnce(async () => {
    put(ORIGINAL.replace("Кастер", "Другой"));
    return "granted";
  });
  await press(game.apply);
  expect(onDisk()).toBe(LOWERED.replace("Кастер", "Другой"));

  put('[Render.13]\r\nBroadcastMarginTop = "0.3"\r\n');
  handle.createWritable.mockRejectedValueOnce(new DOMException("locked", "NoModificationAllowedError"));
  await press(game.apply);
  expect(status()).toBe(game.status.busy);
  put(LOWERED);
  await press(game.restore);
  expect(onDisk()).toBe(ORIGINAL);
});

it("without a kept copy takes out our line and nobody else's", async () => {
  const refuse = () => {
    throw new Error("refused");
  };
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse });
  await render();
  await press(game.restore);
  expect(onDisk()).toBe(ORIGINAL);
  expect(status()).toBe(game.status.alreadyRestored);
  await press(game.apply);
  expect(status()).toBe(game.status.applied);
  await press(game.restore);
  expect(onDisk()).toBe('[Render.13]\r\nName = "Кастер"\r\n');
});

it("writes nothing when the line is right already, and keeps the first copy", async () => {
  await render();
  await press(game.apply);
  handle.createWritable.mockClear();
  handle.requestPermission.mockClear();
  await press(game.apply);
  expect(status()).toBe(game.status.alreadyApplied);
  expect(handle.requestPermission).not.toHaveBeenCalled();
  expect(handle.createWritable).not.toHaveBeenCalled();
  await press(game.restore);
  expect(onDisk()).toBe(ORIGINAL);
});

it("refuses another file and one it cannot give back byte for byte", async () => {
  await render();
  handle.name = "Settings_v0.txt";
  await press(game.apply);
  expect(status()).toBe(game.status.wrongFile.replace("{file}", "Settings_v0.ini"));

  handle.name = "Settings_v0.ini";
  for (const bytes of [
    [0x5b, 0xca, 0xe0, 0x5d],
    [0x5b, 0x00, 0x41, 0x00]
  ]) {
    disk = new Uint8Array(bytes);
    await press(game.apply);
    expect(status()).toBe(game.status.unreadable);
  }
  expect(handle.createWritable).not.toHaveBeenCalled();
});

it("tells a refused permission from a file the game holds, and a closed picker is nothing", async () => {
  await render();
  handle.requestPermission.mockResolvedValue("denied");
  await press(game.apply);
  expect(status()).toBe(game.status.permission);

  handle.requestPermission.mockResolvedValue("granted");
  handle.createWritable.mockRejectedValue(new DOMException("locked", "NoModificationAllowedError"));
  await press(game.apply);
  expect(status()).toBe(game.status.busy);

  picker.mockRejectedValue(new DOMException("closed", "AbortError"));
  await press(game.apply);
  expect(status()).toBe("");
  expect(button(game.apply)?.disabled).toBe(false);
  expect(onDisk()).toBe(ORIGINAL);
});

it("explains the change by hand where the browser cannot do it, and on request where it can", async () => {
  await render();
  expect(host.textContent).not.toContain(OVERWATCH_LINE);
  await press(game.manual);
  expect(host.textContent).toContain(OVERWATCH_LINE);

  await act(async () => root.unmount());
  root = createRoot(host);
  Object.assign(window, { obsstudio: {} });
  await render();
  expect(button(game.apply)).toBeUndefined();
  expect(host.textContent).toContain(OVERWATCH_LINE);
  expect(host.textContent).toContain("[Render.13]");
});
