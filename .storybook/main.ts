import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { StorybookConfig } from "@storybook/react-vite";

const require = createRequire(import.meta.url);

const config: StorybookConfig = {
  stories: ["../src/**/*.mdx", "../src/**/*.stories.@(js|jsx|mjs|ts|tsx)"],
  addons: [getAbsolutePath("@storybook/addon-links"), getAbsolutePath("@storybook/addon-docs")],

  framework: {
    name: getAbsolutePath("@storybook/react-vite"),
    options: {},
  },

  staticDirs: ["../test_data"],

  // Storybook reuses vite.config.ts, which includes the PWA plugin. Its
  // service worker is meaningless here and its precache step fails on
  // Storybook's multi-MB runtime bundle, so drop it.
  viteFinal: async (config) => {
    config.plugins = (config.plugins ?? [])
      .flat(Infinity)
      .filter(
        (plugin) =>
          !(plugin && typeof plugin === "object" && "name" in plugin && plugin.name.startsWith("vite-plugin-pwa"))
      );
    return config;
  },
};

export default config;

function getAbsolutePath(value: string): string {
  return dirname(require.resolve(join(value, "package.json")));
}
