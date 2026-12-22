import type { Addr } from "../shared/types.ts";
import { getKv, listInfos, setKv } from "./db.ts";
import { listGroups } from "./lore.ts";

// lore also hosts projects that are not the kernel. Adding one of these lists yourself still works.
const OTHER = /^(org\.(yoctoproject|openembedded|nongnu|gnu|dpdk|mlmmj|netbsd|u-boot-project|trustedfirmware|xenproject)\.|net\.busybox\.|io\.groups\.u-boot|org\.kernel\.vger\.git$|dev\.linux\.lists\.(yocto|u-boot))/;
/** Used only until the list of lists has been downloaded once. */
const FALLBACK = /@(vger\.kernel\.org|linux\.dev|infradead\.org|kvack\.org|ozlabs\.org)$/;
/** Domains asked for when looking back through an existing mailbox. */
export const SEARCH_DOMAINS = ["vger.kernel.org", "lists.linux.dev", "lists.infradead.org", "kvack.org", "lists.ozlabs.org", "lists.freedesktop.org", "alsa-project.org", "lists.sourceforge.net", "lists.linuxfoundation.org"];

/** Lists move between example.org and lists.example.org, so both spell the same list. */
const key = (address: string): string => address.toLowerCase().replace(/@lists?\./, "@");

export function groupAddress(group: string): string {
  const parts = group.split(".").reverse();
  return `${parts[0]}@${parts.slice(1).join(".")}`;
}

export type KernelTest = (to: Addr[], listId?: string) => boolean;

export function kernelTest(groups: string[], extra: string[]): KernelTest {
  const lists = new Set([...groups.filter((g) => !OTHER.test(g)).map(groupAddress), ...extra].map(key));
  const known = (address: string): boolean => {
    const k = key(address);
    return lists.has(k) || (!groups.length && FALLBACK.test(k) && k !== "git@vger.kernel.org");
  };
  return (to, listId = "") => {
    const id = listId.match(/<([^<>.\s]+)\.([^<>\s]+)>/);
    return to.some((a) => known(a.address)) || (!!id && known(`${id[1]}@${id[2]}`));
  };
}

const WEEK = 7 * 86_400_000;
export async function loadKernelTest(): Promise<KernelTest> {
  let saved = getKv<{ at: number; groups: string[] }>("kernel-lists");
  if (!saved || Date.now() - saved.at > WEEK) {
    const groups = await listGroups().catch(() => []);
    if (groups.length) setKv("kernel-lists", (saved = { at: Date.now(), groups }));
  }
  return kernelTest(saved?.groups ?? [], listInfos().map((l) => l.address));
}
