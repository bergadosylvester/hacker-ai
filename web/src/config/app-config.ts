import { t } from "@/i18n";

import packageJson from "../../package.json";

const currentYear = new Date().getFullYear();

export const APP_CONFIG = {
  name: "BombAI",
  version: packageJson.version,
  copyright: `© ${currentYear}, BombAI. Built on ARTEX.`,
  meta: {
    title: t("BombAI — Website Architecture Blueprints"),
    description: t("Evidence-backed website observation and reconstruction planning, powered by ARTEX"),
  },
};
