import React from "react";

/**
 * Renders the consolidated Additional Services table between the main Services
 * table and Complimentary Services table.
 *
 * - `showPricing={false}` (Quotation / Public Quotation): 3 columns
 *   Additional Service | Service (Category) | Quantity
 * - `showPricing={true}` (Proforma / Balance Proforma / Invoice / Proposal): 5 columns
 *   Additional Service | Service (Category) | Quantity | Price (₹) | Total (₹)
 */
export default function ConsolidatedAdditionalServicesTable({
  consolidatedAddons = [],
  showPricing = false,
  formatPrice = (val) => Number(val || 0).toLocaleString("en-IN"),
  headerClassName = "bg-gray-100 text-gray-900",
  title = "Additional Services",
}) {
  if (!Array.isArray(consolidatedAddons) || consolidatedAddons.length === 0) {
    return null;
  }

  return (
    <section className="mb-3 text-sm text-gray-900">
      <div className="font-semibold text-xs text-gray-700 uppercase tracking-wider mb-1">
        {title}
      </div>
      <table className="w-full border text-xs text-gray-900">
        <thead className={headerClassName}>
          <tr>
            <th className="border px-2 py-1 text-left">Additional Service</th>
            <th className="border px-2 py-1 text-left">Service (Category)</th>
            <th className="border px-2 py-1 text-right">Quantity</th>
            {showPricing && (
              <>
                <th className="border px-2 py-1 text-right">Price (₹)</th>
                <th className="border px-2 py-1 text-right">Total (₹)</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {consolidatedAddons.map((addon, aIdx) => {
            const attachments =
              Array.isArray(addon.attachments) && addon.attachments.length > 0
                ? addon.attachments
                : [{ serviceName: "Service", categoryName: "" }];
            const span = attachments.length;

            return attachments.map((att, attIdx) => {
              const serviceLabel = att.categoryName
                ? `${att.serviceName} (${att.categoryName})`
                : att.serviceName;

              return (
                <tr
                  key={`consolidated-addon-${addon.masterId}-${aIdx}-${attIdx}`}
                  className="bg-white text-gray-900"
                >
                  {attIdx === 0 && (
                    <td
                      className="border px-2 py-1 align-middle font-medium text-left"
                      rowSpan={span}
                    >
                      {addon.name}
                    </td>
                  )}
                  <td className="border px-2 py-1 text-left">{serviceLabel}</td>
                  {attIdx === 0 && (
                    <td
                      className="border px-2 py-1 align-middle text-right font-medium"
                      rowSpan={span}
                    >
                      {addon.totalQuantity}
                    </td>
                  )}
                  {showPricing && attIdx === 0 && (
                    <>
                      <td
                        className="border px-2 py-1 align-middle text-right"
                        rowSpan={span}
                      >
                        ₹{formatPrice(addon.unitPrice)}
                      </td>
                      <td
                        className="border px-2 py-1 align-middle text-right"
                        rowSpan={span}
                      >
                        ₹{formatPrice(addon.totalAmount)}
                      </td>
                    </>
                  )}
                </tr>
              );
            });
          })}
        </tbody>
      </table>
    </section>
  );
}

