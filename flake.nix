{
  description = "hackaton — Cardano protocol project";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};

        # `shell` picks which dev shell to compose from components that ship
        # their own flake: "default" (with editor/lint tooling) or "minimal".
        mkShell = shell: pkgs.mkShell {
          name = "hackaton";

          buildInputs = with pkgs; [
            just
            aiken
            nodejs
          ];

          shellHook = ''
            echo "hackaton dev shell"
            echo "Run 'just' to see available tasks."
          '';
        };
      in
      {
        devShells.default = mkShell "default";

        # Toolchains only, without language servers or linters that build from
        # source. Used by CI: `nix develop .#minimal`.
        devShells.minimal = mkShell "minimal";
      });
}
