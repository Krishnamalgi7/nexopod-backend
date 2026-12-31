
const buildPickMeLaterSms = ({
  recipientType,
  bookingReference,
  accessLink,
  pickupPin,
}) => {
  if (!bookingReference || !accessLink) {
    throw new Error("Booking reference and access link are required.");
  }

    const recipientLabel =
    recipientType === "assigned_picker" ? "Picker" : "Customer";

  if (pickupPin && !/^[0-9]{4}$/.test(String(pickupPin))) {
    throw new Error("A valid four-digit pickup PIN is required.");
  }

  const pinMessage = pickupPin
    ? ` Your pickup PIN is ${pickupPin}.`
    : "";

  return (
    `NexonPod: Your Pick Me Later booking ${bookingReference} is confirmed.` +
    `${pinMessage} Open your collection link: ${accessLink}`
  );
};

const buildOtpSms = ({ otp, validityMinutes = 2 }) => {
  if (!otp || !/^[0-9]{4,6}$/.test(String(otp))) {
    throw new Error("A valid OTP is required.");
  }

  return (
    `NexonPod: Your verification OTP is ${otp}. ` +
    `It is valid for ${validityMinutes} minutes. Do not share it with anyone.`
  );
};

module.exports = {
  buildPickMeLaterSms,
  buildOtpSms,
};
