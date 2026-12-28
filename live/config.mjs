import { homedir } from "node:os";
import { join } from "node:path";
export const dataDirectory = () =>
  process.env.ADMISSIONS_DATA_DIR ||
  join(
    process.env.LOCALAPPDATA ||
      process.env.XDG_DATA_HOME ||
      join(homedir(), ".local", "share"),
    "OfflineSync",
    "Admissions",
  );
