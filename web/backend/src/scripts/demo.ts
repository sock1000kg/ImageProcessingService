import { parseArgs } from "node:util";
import { closeDatabase } from "../db";
import { resetDemoAccount, seedDemoAccount, snapshotDemoFromUser } from "../services/demo.service";

const USAGE = [
  "Usage:",
  "  demo seed [--strict]",
  "  demo reset [--no-strict]",
  "  demo snapshot --from-username <username> [--batches <id1,id2,...>]",
].join("\n");

async function main(): Promise<void> {
  try {
    const [subcommand, ...rest] = process.argv.slice(2);
    switch (subcommand) {
      case "seed": {
        const { values } = parseArgs({
          args: rest,
          options: { strict: { type: "boolean", default: false } },
        });
        await seedDemoAccount({ strict: values.strict });
        break;
      }
      case "reset": {
        const { values } = parseArgs({
          args: rest,
          options: { strict: { type: "boolean", default: true } },
          allowNegative: true,
        });
        await resetDemoAccount({ strict: values.strict });
        break;
      }
      case "snapshot": {
        const { values } = parseArgs({
          args: rest,
          options: {
            "from-username": { type: "string" },
            batches: { type: "string" },
          },
        });
        const username = values["from-username"];
        if (!username) {
          throw new Error(USAGE);
        }
        const batchIds = values.batches
          ?.split(",")
          .map((id) => id.trim())
          .filter(Boolean);
        const summary = await snapshotDemoFromUser({ username, batchIds });
        console.log(
          `Demo snapshot created: ${summary.faceLists} face list(s), ${summary.batches} batch(es), ${summary.jobs} job(s), ${summary.objectsCopied} object(s) copied`,
        );
        break;
      }
      default:
        throw new Error(USAGE);
    }
  } catch (error) {
    console.error("Demo CLI error:", error);
    process.exitCode = 1;
  } finally {
    await closeDatabase().catch(() => {});
  }
}

void main();
