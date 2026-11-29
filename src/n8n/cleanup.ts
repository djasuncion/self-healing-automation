import { connect, jsonFile } from "./setup.ts";

/** Removes only the workflows recorded as created by this project. */
const { client } = connect();
const ids = jsonFile<Record<string, string>>("n8n-ids.json", {}).load();
for (const [slot, id] of Object.entries(ids)) {
  await client.remove(id);
  console.log(`removed the ${slot} demo workflow`);
}
if (Object.keys(ids).length === 0) console.log("nothing to remove");
