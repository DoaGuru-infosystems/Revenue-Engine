/**
 * Shared utilities for consolidating Additional Services across
 * Quotation, Proforma, Balance Proforma, Invoice, Proposal, and Proposal PDF.
 */

export const parseAddonArray = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

export const hasMasterAddonId = (addon) =>
  Boolean(addon && addon.master_id !== null && addon.master_id !== undefined && addon.master_id !== "");

/**
 * Consolidates additional services across a list of service entries:
 *   entry: { serviceName, categoryName, quantity, additional_services }
 *
 * Groups by `master_id` when present, falling back to normalized
 * `name + unitPrice` for legacy addons without `master_id`.
 */
export const consolidateMasterAddons = (serviceEntries = []) => {
  const groups = new Map();

  for (const entry of serviceEntries) {
    const addons = parseAddonArray(entry?.additional_services);
    if (addons.length === 0) continue;

    const serviceName = String(entry?.serviceName || "Service").trim();
    const categoryName = String(entry?.categoryName || "").trim();
    const fallbackQty = Number(entry?.quantity) || 1;

    for (const addon of addons) {
      if (!addon) continue;

      const addonName = String(
        addon.name || addon.additional_service_name || "Additional Service"
      ).trim();
      const unitPrice = Number(addon.amount ?? addon.unit_price ?? addon.price) || 0;
      const addonQty = Number(addon.quantity) || fallbackQty;
      const key = hasMasterAddonId(addon)
        ? `master:${addon.master_id}`
        : `name:${addonName.toLowerCase()}::${unitPrice}`;

      if (!groups.has(key)) {
        groups.set(key, {
          key,
          masterId: addon.master_id ?? null,
          name: addonName,
          unitPrice,
          totalQuantity: 0,
          totalAmount: 0,
          attachments: [],
        });
      }

      const group = groups.get(key);
      group.totalQuantity += addonQty;
      group.totalAmount += unitPrice * addonQty;
      group.attachments.push({
        serviceName,
        categoryName,
        quantity: addonQty,
      });
    }
  }

  return Array.from(groups.values());
};

/**
 * Helper to consolidate addons from flat row objects (Quotation / Proposal rows).
 */
export const consolidateAddonsFromRows = (rows = []) =>
  consolidateMasterAddons(
    (Array.isArray(rows) ? rows : []).map((row) => ({
      serviceName: String(row?.service_name || row?.service || "Service").trim(),
      categoryName:
        row?.category_name && row.category_name !== "—" && row.category_name !== "-"
          ? row.category_name
          : "",
      quantity: Number(row?.quantity) || 1,
      additional_services: row?.additional_services,
    }))
  );

/**
 * Converts `graphicData` (grouped by service -> editingTypes) into flat
 * entries for `consolidateMasterAddons`.
 */
export const extractEntriesFromGraphicData = (graphicData = []) => {
  const entries = [];
  for (const service of Array.isArray(graphicData) ? graphicData : []) {
    const editingTypes = Array.isArray(service?.editingTypes)
      ? service.editingTypes
      : [];
    const rawTitle =
      service?.service && service.service.toLowerCase() === "proposal item"
        ? editingTypes[0]?.category || service.service
        : service?.service;
    const parentTitle =
      rawTitle &&
      (rawTitle.toLowerCase() === "service charge" ||
        rawTitle.toLowerCase() === "ads service charge")
        ? "Ads Service Charge"
        : rawTitle || "Service";

    for (const edit of editingTypes) {
      entries.push({
        serviceName: parentTitle,
        categoryName:
          edit?.category && edit.category !== "N/A" ? edit.category : "",
        quantity: Number(edit?.quantity) || 1,
        additional_services: edit?.additional_services,
      });
    }
  }
  return entries;
};

export const consolidateAddonsFromGraphicData = (graphicData = []) =>
  consolidateMasterAddons(extractEntriesFromGraphicData(graphicData));

