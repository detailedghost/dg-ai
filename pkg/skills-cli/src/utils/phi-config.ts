import { readDgToml } from "@dg/common/node";

/** The `[pw] phi_sites` list. A config that cannot be read throws, so a caller never opens a browser without the list. */
export const readPhiSites = (env: NodeJS.ProcessEnv = process.env): readonly string[] => readDgToml(env).pw.phi_sites;
