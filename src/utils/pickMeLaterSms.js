const getPickMeLaterSmsRecipients = (
  booking,
  {
    pickerAccessLink = null,
    selfCollectionAccessLink = null,
    pickupPin = null,
  } = {},
) => {
  if (process.env.PICK_ME_LATER_SMS_ENABLED !== "true") {
    return [];
  }

  if (!booking || booking.service !== "Pick Me Later") {
    return [];
  }

  const recipients = [];

  // Customer can collect their own items, even when a picker is assigned.
  if (
    process.env.PICK_ME_LATER_SELF_COLLECTION_SMS_ENABLED === "true" &&
    /^[0-9]{10}$/.test(booking.customerPhone || "") &&
    selfCollectionAccessLink
  ) {
    recipients.push({
      recipientType: "customer",
      phone: booking.customerPhone,
      bookingReference: booking.bookingReference,
      accessLink: selfCollectionAccessLink,
      pickupPin,
    });
  }

  // Assigned pickers can also collect items.
  if (
    booking.assignPicker &&
    process.env.PICK_ME_LATER_ASSIGNED_PICKER_SMS_ENABLED === "true" &&
    pickerAccessLink
  ) {
    recipients.push(
      ...(booking.pickers || [])
        .filter((picker) => /^[0-9]{10}$/.test(picker.pickerPhone || ""))
        .map((picker) => ({
          recipientType: "assigned_picker",
          phone: picker.pickerPhone,
          bookingReference: booking.bookingReference,
          accessLink: pickerAccessLink,
          pickupPin,
        })),
    );
  }

  return recipients;
};

module.exports = { getPickMeLaterSmsRecipients };
