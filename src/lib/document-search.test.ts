import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import {
  buildContractReferenceLikePattern,
  contractReferenceKeySql,
  normalizeContractReference,
} from "./document-search";

describe("contract reference search", () => {
  it("normalizes separators, case and zero padding", () => {
    expect(normalizeContractReference("MOT-0893")).toBe("MOT893");
    expect(normalizeContractReference("mot 893")).toBe("MOT893");
    expect(normalizeContractReference("2024-MOT-0355-02")).toBe("2024MOT35502");
    expect(normalizeContractReference("0893")).toBe("893");
  });

  it("only builds a pattern for searches with digits", () => {
    expect(buildContractReferenceLikePattern("Nestor")).toBeNull();
    expect(buildContractReferenceLikePattern("MOT-893")).toBe("%MOT893%");
  });

  it("matches the SQL key with the JS normalization", async () => {
    const db = new PGlite();
    await db.exec(
      "create table m(numero_contrato text); insert into m values ('MOT-0893'),('CAR-2893'),('2024-MOT-355'),(null);"
    );
    const find = async (search: string) =>
      (
        await db.query<{ numero_contrato: string }>(
          `select numero_contrato from m where ${contractReferenceKeySql("numero_contrato")} like $1 order by 1`,
          [buildContractReferenceLikePattern(search)]
        )
      ).rows.map((row) => row.numero_contrato);

    expect(await find("MOT-893")).toEqual(["MOT-0893"]);
    expect(await find("mot 0893")).toEqual(["MOT-0893"]);
    expect(await find("MOT 355")).toEqual(["2024-MOT-355"]);
    expect(await find("893")).toEqual(["CAR-2893", "MOT-0893"]);
    await db.close();
  });
});
