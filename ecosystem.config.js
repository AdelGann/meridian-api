module.exports = {
  apps: [
    {
      name: "meridian-api",
      script: "dist/main.js",
      cwd: __dirname,
      interpreter: "node",
      env: { NODE_ENV: "production" },
      max_memory_restart: "500M",
    },
  ],
};
