import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Settings } from "@/lib/types";

const exec = promisify(execFile);

export type ImageWorkload = {
  name: string;
  image: string;
  tag: string;
  /** Commit the image was built from: tags are `{epoch}-{commit_sha}` (rollbacks add `-rollback`). */
  sha?: string;
  ready: boolean;
};

type K8sDeployment = {
  metadata: { name: string; generation?: number };
  spec: { replicas?: number; template: { spec: { containers: { image: string }[] } } };
  status?: { observedGeneration?: number; replicas?: number; updatedReplicas?: number; availableReplicas?: number };
};

const imageName = (ref: string) => ref.split("@")[0].split("/").pop()!.split(":")[0];
const imageTag = (ref: string) => (ref.split("@")[0].split("/").pop()!.split(":")[1] ?? "");
const tagSha = (tag: string) => tag.match(/(?:^|-)([0-9a-f]{40})(?:-|$)/)?.[1];

/** Every production Deployment running `image`, with the commit it runs and whether its rollout finished. Read-only. */
export async function workloadsForImage(s: Settings, image: string): Promise<ImageWorkload[]> {
  const args = ["get", "deploy", "-n", s.deploy.namespace, "-o", "json", "--request-timeout=30s"];
  if (s.deploy.kubeContext) args.unshift("--context", s.deploy.kubeContext);
  let stdout: string;
  try {
    ({ stdout } = await exec("kubectl", args, { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    const err = e as { stderr?: string; message: string; code?: string };
    if (err.code === "ENOENT") throw new Error("kubectl is not installed on this machine");
    throw new Error(`kubectl: ${(err.stderr || err.message).trim().slice(0, 400)}`);
  }
  const items = (JSON.parse(stdout) as { items: K8sDeployment[] }).items;
  const out: ImageWorkload[] = [];
  for (const d of items) {
    const ref = d.spec.template.spec.containers.map((c) => c.image).find((i) => imageName(i) === image);
    if (!ref) continue;
    const want = d.spec.replicas ?? 1;
    const st = d.status ?? {};
    const ready =
      (st.observedGeneration ?? 0) >= (d.metadata.generation ?? 0) &&
      (want === 0 || ((st.updatedReplicas ?? 0) >= want && (st.availableReplicas ?? 0) >= want && (st.replicas ?? 0) <= want));
    const tag = imageTag(ref);
    out.push({ name: d.metadata.name, image, tag, sha: tagSha(tag), ready });
  }
  return out;
}

/**
 * When production actually started running `image` built from one of `shas`: the latest creation time of
 * the ReplicaSets with that image (one per Deployment, created as the rollout reaches it). Read-only.
 */
export async function rolloutTime(s: Settings, image: string, shas: string[]): Promise<string | undefined> {
  const args = ["get", "rs", "-n", s.deploy.namespace, "-o", "json", "--request-timeout=30s"];
  if (s.deploy.kubeContext) args.unshift("--context", s.deploy.kubeContext);
  const { stdout } = await exec("kubectl", args, { timeout: 60_000, maxBuffer: 128 * 1024 * 1024 });
  const items = (JSON.parse(stdout) as { items: { metadata: { creationTimestamp: string }; spec: { template: { spec: { containers: { image: string }[] } } } }[] }).items;
  for (const sha of shas) {
    const times = items
      .filter((r) => r.spec.template.spec.containers.some((c) => imageName(c.image) === image && tagSha(imageTag(c.image)) === sha))
      .map((r) => r.metadata.creationTimestamp)
      .sort();
    if (times.length) return times[times.length - 1];
  }
  return undefined;
}

export async function testKube(s: Settings) {
  const args = ["get", "deploy", "-n", s.deploy.namespace, "--request-timeout=20s", "-o", "name"];
  if (s.deploy.kubeContext) args.unshift("--context", s.deploy.kubeContext);
  const { stdout } = await exec("kubectl", args, { timeout: 40_000, maxBuffer: 16 * 1024 * 1024 });
  const ctx = s.deploy.kubeContext || (await exec("kubectl", ["config", "current-context"])).stdout.trim();
  return `${ctx} · ${stdout.trim().split("\n").filter(Boolean).length} deployments in ${s.deploy.namespace}`;
}
