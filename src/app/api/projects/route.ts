import { DEFAULT_MODE, isMode } from '@/lib/modes';
import { createProject, listProjects } from '@/server/harness';
import { handle, readJson } from '@/server/http';

export const GET = (req: Request) => handle(req, async (who) => Response.json(listProjects(who)));

export const POST = (req: Request) => handle(req, async (who) => {
  const body = await readJson(req);
  const id = createProject(body.prompt, isMode(body.mode) ? body.mode : DEFAULT_MODE, who);
  return Response.json({ id }, { status: 201 });
});
