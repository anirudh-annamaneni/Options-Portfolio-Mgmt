import { demoState } from "./demo.js";
export function installZeroDteRoutes(app, service) {
  app.get("/api/zero-dte", (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json(
        req.query.mode === "demo"
          ? demoState(req.query.scenario || "range", req.query.step)
          : service.view(),
      );
    } catch {
      res.status(400).json({ error: "Invalid demo scenario." });
    }
  });
  app.post("/api/zero-dte/verify", async (_req, res) => {
    await service.run();
    res.json(service.view());
  });
  app.post("/api/zero-dte/attach", async (req, res) => {
    try {
      res.json(await service.attach(req.body?.orderId));
    } catch {
      res
        .status(409)
        .json({
          error:
            "Could not confirm exact opening fills for this idea. Check the opening order ID, session, and package.",
        });
    }
  });
  app.post("/api/zero-dte/paper", async (_req, res) => {
    try {
      res.json(await service.paper());
    } catch {
      res
        .status(409)
        .json({
          error:
            "Paper entry requires a current, freshly validated idea. Refresh verification.",
        });
    }
  });
}
