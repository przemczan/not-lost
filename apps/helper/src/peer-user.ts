import { execFileSync } from "node:child_process";

/** Answers the user database's line for a user, as `getent passwd <name>` prints it; throws for an unknown user. */
export type PasswdLookup = (name: string) => string;

const getentPasswd: PasswdLookup = (name) => execFileSync("getent", ["passwd", name], { encoding: "utf8" });

/**
 * The uid of a user by name. The service user's uid differs per host (sysusers picks it), so the unit
 * names the peer and the helper resolves it at start; Node has no getpwnam, hence getent.
 */
export function userIdOf(name: string, lookup: PasswdLookup = getentPasswd): number {
  let entry: string;
  try {
    entry = lookup(name).trim();
  } catch {
    throw new Error(`There is no user "${name}" to serve.`);
  }
  const [entryName, , uidText] = entry.split(":");
  const uid = Number(uidText);
  if (entryName !== name || uidText === "" || !Number.isInteger(uid) || uid < 0) {
    throw new Error(`The user database's entry for "${name}" has no uid: ${entry}`);
  }
  return uid;
}
