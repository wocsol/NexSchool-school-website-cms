import type { NextApiRequest, NextApiResponse } from "next";
import { getDatabaseReadiness } from "@/lib/install/status";

export default async function handler(request: NextApiRequest, response: NextApiResponse) {
  if (!["GET", "POST"].includes(request.method || "")) {
    response.setHeader("Allow", "GET, POST");
    response.status(405).json({
      success: false,
      message: "Use GET or POST to test the database.",
    });
    return;
  }

  const readiness = await getDatabaseReadiness(
    request.method === "POST" ? request.body?.database : undefined,
  );

  response.status(200).json(readiness);
}
