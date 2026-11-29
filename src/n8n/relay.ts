export const NETWORK = "sha-demo-net";
export const RELAY = "sha-demo-relay";
/** Any image with Node would do. This is the n8n image, so nothing extra is downloaded. */
export const IMAGE = "n8nio/n8n:2.32.7";
const LABEL = "sha-demo.relay";

/** Runs one docker command. `ok` is false when it exits with an error. */
export type Docker = (args: string[]) => { ok: boolean; out: string };

function must(docker: Docker, args: string[]): string {
  const result = docker(args);
  if (!result.ok) throw new Error(`docker ${args.slice(0, 2).join(" ")} failed: ${result.out.trim()}`);
  return result.out.trim();
}

/** Removes the relay only if this command created it. */
export function relayDown(docker: Docker): "removed" | "absent" {
  const found = docker(["container", "inspect", "--format", `{{index .Config.Labels "${LABEL}"}}`, RELAY]);
  if (!found.ok) {
    if (/no such (container|object)/i.test(found.out)) return "absent";
    throw new Error(`docker container inspect failed: ${found.out.trim()}`);
  }
  if (found.out.trim() !== "yes") throw new Error(`a container named ${RELAY} exists that this command did not create`);
  must(docker, ["rm", "--force", RELAY]);
  return "removed";
}

/** Puts the n8n container and a fresh relay on one network. The n8n container is not restarted or changed otherwise. */
export function relayUp(docker: Docker, script: string, n8nContainer: string): void {
  const networks = must(docker, [
    "container", "inspect", "--format", "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}", n8nContainer,
  ]).split(/\s+/);
  if (!docker(["network", "inspect", NETWORK]).ok) must(docker, ["network", "create", NETWORK]);
  if (!networks.includes(NETWORK)) must(docker, ["network", "connect", NETWORK, n8nContainer]);
  relayDown(docker);
  must(docker, [
    "run", "--detach", "--name", RELAY, "--label", `${LABEL}=yes`, "--network", NETWORK,
    "--entrypoint", "node", IMAGE, "--input-type=module", "-e", script,
  ]);
}
