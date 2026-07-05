import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";

export default [
  {
    files: ["src/renderers/**/*.ts", "src/render/**/*.ts"],
    languageOptions: {
      parser: tsparser,
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules: {
      // Determinism contract: renderers must only draw from the seeded
      // rng/noise handed to them via RendererMount — never wall-clock or
      // unseeded randomness. See plan "Determinism contract" rule 4.
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: "Use mount.rng (SeededRng) instead — see determinism contract." },
        { object: "Date", property: "now", message: "Renderers must be frame-index driven, not wall-clock driven." },
        { object: "performance", property: "now", message: "Renderers must be frame-index driven, not wall-clock driven." },
      ],
    },
  },
];
