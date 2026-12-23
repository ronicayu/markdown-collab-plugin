// VS Code doesn't re-read a file that changed on disk while its document has
// unsaved edits: the save then fails and asks the person to compare or
// overwrite. An agent writing the file somebody is typing in is this
// extension's ordinary case, so before a save the two are merged. Only edits
// to the same words are left to VS Code's question.
//
// The merged text goes to disk first and into the document second: VS Code
// lets a save through when the file already holds exactly what it would write.
import * as vscode from "vscode";
import { mergeText } from "./mergeText";

/** The last text known to have been both the document's and the file's. */
const shared = new Map<string, string>();

const lf = (text: string): string => text.replace(/\r\n?/g, "\n");

async function onDisk(document: vscode.TextDocument): Promise<{ text: string; bom: boolean } | null> {
  const encoding = (document as { encoding?: string }).encoding;
  if (encoding !== undefined && encoding !== "utf8" && encoding !== "utf8bom") return null;
  try {
    const bytes = await vscode.workspace.fs.readFile(document.uri);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const bom = text.startsWith("\uFEFF");
    return { text: lf(bom ? text.slice(1) : text), bom };
  } catch {
    // Missing, unreadable or not UTF-8: the save itself says what's wrong.
    return null;
  }
}

/** Call when the document may have just met the file: opened, saved, re-read. */
export async function noteShared(document: vscode.TextDocument): Promise<void> {
  const text = lf(document.getText());
  if ((await onDisk(document))?.text === text) shared.set(document.uri.toString(), text);
}

export function forgetShared(uri: vscode.Uri): void {
  shared.delete(uri.toString());
}

/**
 * The document's text with the file's outside changes merged in, already
 * written to the file, for the caller to put into the document. Null when
 * there is nothing to bring in, or the two changed the same words.
 */
export async function mergeOutsideWrite(document: vscode.TextDocument): Promise<string | null> {
  const key = document.uri.toString();
  const disk = await onDisk(document);
  const base = shared.get(key);
  const ours = lf(document.getText());
  if (!disk || base === undefined || disk.text === ours || disk.text === base) return null;
  const merged = mergeText(base, ours, disk.text);
  if (merged === null) return null;
  const text = document.eol === vscode.EndOfLine.CRLF ? merged.replace(/\n/g, "\r\n") : merged;
  if (merged !== disk.text) {
    await vscode.workspace.fs.writeFile(document.uri, new TextEncoder().encode((disk.bom ? "\uFEFF" : "") + text));
  }
  // The file is now `ours` plus the outside changes. Should typing overtake
  // the caller's edit, the next save merges from here.
  shared.set(key, ours);
  return text;
}
