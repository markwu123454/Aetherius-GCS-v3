use mavlink::dialects::ardupilotmega::AUTOPILOT_VERSION_DATA;

use super::VehicleSnapshot;

/// `flight_sw_version` packs major/minor/patch/`FIRMWARE_VERSION_TYPE`, MSB to LSB.
/// `*_custom_version` are git hashes.
pub fn apply(snapshot: &mut VehicleSnapshot, data: &AUTOPILOT_VERSION_DATA) {
    let v = data.flight_sw_version;
    snapshot.flight_sw_major = Some((v >> 24) as u8);
    snapshot.flight_sw_minor = Some((v >> 16) as u8);
    snapshot.flight_sw_patch = Some((v >> 8) as u8);
    snapshot.flight_sw_version_type = Some(v as u8);
    snapshot.board_version = Some(data.board_version);
    snapshot.board_vendor_id = Some(data.vendor_id);
    snapshot.board_product_id = Some(data.product_id);
    // All zero when the firmware was built without its git hash.
    snapshot.flight_custom_version = (!data.flight_custom_version.iter().all(|&b| b == 0))
        .then(|| data.flight_custom_version.iter().map(|b| format!("{b:02x}")).collect());

    // `uid2` supersedes `uid` when non-zero, per the spec.
    snapshot.board_uid = if data.uid2.iter().any(|&b| b != 0) {
        Some(data.uid2.iter().map(|b| format!("{b:02x}")).collect())
    } else if data.uid != 0 {
        Some(format!("{:016x}", data.uid))
    } else {
        None
    };
}
