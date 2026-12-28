export function assertNotProductionDatabase(databaseUrl, testName) {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `${testName}: DATABASE_URL ("${dbName ?? "?"}") không rõ ràng là DB test ` +
        "— từ chối chạy để tránh đọc/canh nhầm production.",
    );
  }
}
