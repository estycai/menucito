import { describe, expect, it } from "vitest";
import type { OrderDelivery } from "@menucito/shared";
import { ADDRESS_STORAGE_KEY, ADDRESS_STORAGE_VERSION, readAddress, writeAddress } from "./address-store";
import type { StorageLike } from "./cart-store";

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

const sampleAddress: OrderDelivery = {
  placeId: "ChIJ123",
  lat: -34.6037,
  lng: -58.3816,
  formattedAddress: "Av. Corrientes 1234, CABA",
  locality: "CABA",
  unit: "Piso 3, depto B",
  betweenStreets: "Talcahuano y Libertad",
  label: "home",
};

describe("address-store", () => {
  it("saves and reads a geocoded address under the device-wide key", () => {
    const storage = fakeStorage();
    writeAddress(storage, sampleAddress);
    expect(Object.keys(storage.data)).toEqual([ADDRESS_STORAGE_KEY]);
    expect(readAddress(storage)).toEqual(sampleAddress);
  });

  it.each([
    ["missing", {}],
    ["corrupt JSON", { [ADDRESS_STORAGE_KEY]: "{not-json" }],
    ["unknown version", { [ADDRESS_STORAGE_KEY]: JSON.stringify({ v: ADDRESS_STORAGE_VERSION + 1, address: sampleAddress }) }],
    ["missing address", { [ADDRESS_STORAGE_KEY]: JSON.stringify({ v: ADDRESS_STORAGE_VERSION }) }],
    [
      "address without coordinates",
      {
        [ADDRESS_STORAGE_KEY]: JSON.stringify({
          v: ADDRESS_STORAGE_VERSION,
          address: { formattedAddress: "Av. Corrientes 1234", locality: "CABA" },
        }),
      },
    ],
    [
      "manual address without coordinates",
      {
        [ADDRESS_STORAGE_KEY]: JSON.stringify({
          v: ADDRESS_STORAGE_VERSION,
          address: { manual: true, formattedAddress: "Av. Corrientes 1234, CABA", locality: "CABA" },
        }),
      },
    ],
  ])("returns null for %s", (_name, data) => {
    expect(readAddress(fakeStorage(data))).toBeNull();
  });

  it("ignores manual addresses when writing", () => {
    const storage = fakeStorage();
    writeAddress(storage, {
      manual: true,
      placeId: null,
      lat: null,
      lng: null,
      formattedAddress: "Av. Corrientes 1234, CABA",
      locality: "CABA",
      unit: null,
      betweenStreets: null,
      label: null,
    });
    expect(storage.data).toEqual({});
  });

  it("handles null or throwing storage safely", () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readAddress(null)).toBeNull();
    expect(readAddress(broken)).toBeNull();
    expect(() => writeAddress(null, sampleAddress)).not.toThrow();
    expect(() => writeAddress(broken, sampleAddress)).not.toThrow();
  });
});
