/**
 * Shared utilities for consolidating master-linked Additional Services
 * across Quotation, Proforma, Balance Proforma, Invoice, and Proposal documents.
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
 * Consolidates master-linked additional services (those with `master_id`)
 * across a list of paid service entries:
 *   entry: { serviceName, categoryName, quantity, additional_services }
 *
 * Legacy addons without `master_id` are excluded here so they continue
 * rendering in their original inline rows.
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
      if (!hasMasterAddonId(addon)) continue;

      const key = String(addon.master_id);
      const addonName =
        addon.name || addon.additional_service_name || "Additional Service";
      const unitPrice = Number(addon.amount || addon.unit_price) || 0;
      const addonQty = Number(addon.quantity) || fallbackQty;

      if (!groups.has(key)) {
        groups.set(key, {
          masterId: addon.master_id,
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
 * Converts `graphicData` (grouped by service -> editingTypes) into flat
 * entries for `consolidateMasterAddons`.
 */
export const extractEntriesFromGraphicData = (graphicData = []) => {
  const entries = [];
  for (const service of graphicData) {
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

