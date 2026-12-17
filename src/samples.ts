// Sample listings: placeholder vehicles that make an empty marketplace easier to picture and that an admin can remove
// in one click. They are marked is_sample, carry no phone number or email, have no photos, are labelled "Sample listing"
// on every page, and cannot receive enquiries. Nothing here is copied from another website.
import { composeTitle, type VehicleClass } from "./vehicles";

export const SAMPLE_SELLER_EMAIL = "samples@dingasoko.invalid";
export const SAMPLE_SELLER_NAME = "DingaSoko sample listings";

type Row = [VehicleClass, string, string, number, string, number, string, string, string, number | null, number, string, string, string];
// class, make, model, year, type, km, fuel, transmission, condition, cc (or battery range km for electric bikes), KES price, county, area, note
const ROWS: Row[] = [
  ["car", "Toyota", "Axio", 2016, "Saloon", 84000, "Petrol", "Automatic", "Foreign used", 1500, 1250000, "Nairobi", "Westlands", "Fuel efficient family saloon with a clean interior and a full service record."],
  ["car", "Toyota", "Vitz", 2015, "Hatchback", 72000, "Petrol", "Automatic", "Foreign used", 1000, 780000, "Mombasa", "Nyali", "Small, easy to park and cheap to run. A good first car for the city."],
  ["car", "Toyota", "Prado TX", 2014, "SUV", 118000, "Diesel", "Automatic", "Foreign used", 2800, 4150000, "Nairobi", "Kilimani", "Seven seats, strong on rough roads. Leather seats and a sunroof."],
  ["car", "Toyota", "Fielder", 2015, "Station wagon", 96000, "Petrol", "Automatic", "Foreign used", 1500, 1090000, "Nakuru", "Milimani", "Large boot, low running costs, popular for family and business use."],
  ["car", "Toyota", "Hilux Double Cab", 2017, "Pickup", 132000, "Diesel", "Manual", "Kenyan used", 2400, 3250000, "Eldoret", "Elgon View", "Work-ready double cab with a canopy and a recent service."],
  ["car", "Toyota", "Noah", 2014, "Van", 110000, "Petrol", "Automatic", "Foreign used", 2000, 1450000, "Kiambu", "Thika Road", "Spacious eight-seater with sliding doors, suited to family trips."],
  ["car", "Mazda", "Demio", 2014, "Hatchback", 91000, "Petrol", "Automatic", "Foreign used", 1300, 720000, "Nairobi", "Ruaka", "Light on fuel with a tidy cabin and good tyres."],
  ["car", "Mazda", "CX-5", 2016, "SUV", 78000, "Diesel", "Automatic", "Foreign used", 2200, 2650000, "Nairobi", "Lavington", "Comfortable crossover with a reverse camera and a smooth diesel engine."],
  ["car", "Mazda", "Axela", 2015, "Saloon", 88000, "Petrol", "Automatic", "Foreign used", 1500, 1180000, "Kisumu", "Milimani", "Sporty handling with a quiet cabin and keyless start."],
  ["car", "Nissan", "Note", 2015, "Hatchback", 69000, "Petrol", "Automatic", "Foreign used", 1200, 760000, "Nairobi", "South B", "Roomy for its size, economical in traffic."],
  ["car", "Nissan", "X-Trail", 2015, "SUV", 101000, "Petrol", "Automatic", "Foreign used", 2000, 1780000, "Nakuru", "Section 58", "Four-wheel drive, seven seats, roof rails and a clean underbody."],
  ["car", "Nissan", "Juke", 2014, "SUV", 83000, "Petrol", "Automatic", "Foreign used", 1600, 1250000, "Mombasa", "Bamburi", "Compact crossover with a distinctive look and a responsive engine."],
  ["car", "Subaru", "Forester", 2018, "SUV", 54000, "Petrol", "Automatic", "Foreign used", 2000, 2650000, "Nanyuki", "Town Centre", "All-wheel drive with eyesight safety features and low mileage."],
  ["car", "Honda", "Fit", 2014, "Hatchback", 87000, "Hybrid", "Automatic", "Foreign used", 1300, 860000, "Nairobi", "Parklands", "Hybrid with very low fuel use and a flexible rear seat."],
  ["car", "Honda", "Vezel", 2016, "SUV", 61000, "Hybrid", "Automatic", "Foreign used", 1500, 2250000, "Nairobi", "Karen", "Stylish hybrid crossover with a quiet ride and a touchscreen."],
  ["car", "Suzuki", "Swift", 2016, "Hatchback", 66000, "Petrol", "Manual", "Kenyan used", 1200, 880000, "Thika", "Section 9", "Lively, light and inexpensive to service."],
  ["car", "Suzuki", "Escudo", 2015, "SUV", 98000, "Petrol", "Automatic", "Foreign used", 1400, 1580000, "Nyeri", "Kamakwa", "Compact all-rounder with a raised ride height for rough roads."],
  ["car", "Volkswagen", "Golf", 2014, "Hatchback", 94000, "Petrol", "Automatic", "Foreign used", 1400, 1480000, "Nairobi", "Kileleshwa", "Turbocharged and refined, with a well-kept interior."],
  ["car", "Mercedes-Benz", "C200", 2013, "Saloon", 121000, "Petrol", "Automatic", "Foreign used", 1800, 2350000, "Nairobi", "Runda", "Executive saloon with leather seats and a full service history."],
  ["car", "BMW", "X3", 2013, "SUV", 125000, "Diesel", "Automatic", "Foreign used", 2000, 2780000, "Nairobi", "Muthaiga", "Spacious premium SUV with all-wheel drive."],
  ["car", "Isuzu", "D-Max", 2016, "Pickup", 140000, "Diesel", "Manual", "Kenyan used", 2500, 2650000, "Kakamega", "Milimani", "Reliable workhorse for farms and building sites."],
  ["car", "Mitsubishi", "Outlander", 2014, "SUV", 105000, "Petrol", "Automatic", "Foreign used", 2400, 1650000, "Mombasa", "Mtwapa", "Seven-seat family SUV with a large boot."],
  ["car", "Toyota", "Harrier", 2015, "SUV", 76000, "Petrol", "Automatic", "Foreign used", 2000, 2650000, "Nairobi", "Lang'ata", "Comfortable crossover with a premium interior."],
  ["car", "Toyota", "Wish", 2013, "Station wagon", 118000, "Petrol", "Automatic", "Foreign used", 1800, 1020000, "Machakos", "Town Centre", "Seven-seater with plenty of room for children and luggage."],
  ["car", "Mazda", "Atenza", 2014, "Saloon", 99000, "Diesel", "Automatic", "Foreign used", 2200, 1750000, "Nairobi", "Kasarani", "Smooth diesel saloon that is easy on fuel on long drives."],
  ["car", "Land Rover", "Discovery 4", 2012, "SUV", 148000, "Diesel", "Automatic", "Foreign used", 3000, 3950000, "Nakuru", "Lanet", "Seven seats and serious off-road ability."],
  ["car", "Toyota", "Probox", 2016, "Van", 102000, "Petrol", "Automatic", "Foreign used", 1500, 960000, "Nairobi", "Industrial Area", "Dependable load carrier for deliveries and small business use."],
  ["car", "Ford", "Ranger", 2017, "Pickup", 99000, "Diesel", "Manual", "Kenyan used", 2200, 3350000, "Eldoret", "Pioneer", "Strong pickup with a tow bar and a bed liner."],
  ["car", "Toyota", "Coaster", 2012, "Minibus", 185000, "Diesel", "Manual", "Kenyan used", 4200, 4600000, "Nairobi", "Mlolongo", "Twenty-three seats, kept in good order for tours and staff transport."],
  ["car", "Tesla", "Model 3", 2021, "Saloon", 42000, "Electric", "Automatic", "Foreign used", null, 6200000, "Nairobi", "Gigiri", "Long-range electric saloon with a fast charging history and a clean record."],
  ["motorbike", "Honda", "CB 125F", 2021, "Standard", 18000, "Petrol", "Manual", "Kenyan used", 125, 165000, "Nairobi", "Roysambu", "Light and economical commuter with a recent service."],
  ["motorbike", "Honda", "XR 150L", 2022, "Off-road", 9500, "Petrol", "Manual", "Kenyan used", 150, 245000, "Nakuru", "Free Area", "Trail-ready with long-travel suspension, good for rough roads."],
  ["motorbike", "Honda", "Dio", 2020, "Scooter", 14000, "Petrol", "Automatic", "Kenyan used", 110, 130000, "Mombasa", "Tudor", "Twist-and-go scooter with under-seat storage."],
  ["motorbike", "Yamaha", "FZ 150", 2021, "Standard", 12500, "Petrol", "Manual", "Kenyan used", 150, 215000, "Nairobi", "Donholm", "Sharp handling with a digital display."],
  ["motorbike", "Yamaha", "YZF R15", 2020, "Sport", 16000, "Petrol", "Manual", "Foreign used", 155, 395000, "Nairobi", "Kilimani", "Fully faired sports bike with a slipper clutch."],
  ["motorbike", "Bajaj", "Boxer 150", 2022, "Boda boda", 22000, "Petrol", "Manual", "Kenyan used", 150, 135000, "Kisumu", "Kibuye", "Tough boda boda bike with a strengthened rear rack."],
  ["motorbike", "Bajaj", "Pulsar NS200", 2021, "Sport", 11000, "Petrol", "Manual", "Kenyan used", 200, 285000, "Nairobi", "Ngong Road", "Quick and light with a strong engine for its size."],
  ["motorbike", "TVS", "HLX 150", 2022, "Boda boda", 19000, "Petrol", "Manual", "Kenyan used", 150, 118000, "Eldoret", "Langas", "Low running costs and spares that are easy to find."],
  ["motorbike", "TVS", "Apache RTR 160", 2021, "Standard", 13000, "Petrol", "Manual", "Kenyan used", 160, 205000, "Thika", "Makongeni", "Sporty commuter with disc brakes front and rear."],
  ["motorbike", "Suzuki", "GN 125", 2019, "Cruiser", 26000, "Petrol", "Manual", "Kenyan used", 125, 150000, "Nyeri", "Ruring'u", "Classic styling, an easy seat height and a reliable engine."],
  ["motorbike", "Haojue", "DR 160", 2022, "Standard", 8000, "Petrol", "Manual", "Kenyan used", 160, 175000, "Machakos", "Mua Hills", "Nearly new with a full toolkit and a spare key."],
  ["motorbike", "KTM", "Duke 200", 2020, "Sport", 15500, "Petrol", "Manual", "Foreign used", 200, 395000, "Nairobi", "Lavington", "Lightweight street bike with quick throttle response."],
  ["motorbike", "Royal Enfield", "Classic 350", 2021, "Cruiser", 10500, "Petrol", "Manual", "Foreign used", 350, 585000, "Nairobi", "Karen", "Retro looks and a relaxed ride for long weekends."],
  ["motorbike", "Honda", "Navi", 2021, "Scooter", 7000, "Petrol", "Automatic", "Kenyan used", 110, 145000, "Nairobi", "Kileleshwa", "Compact scooter for short trips, very light on fuel."],
  ["motorbike", "Yamaha", "Crux", 2019, "Boda boda", 31000, "Petrol", "Manual", "Kenyan used", 110, 98000, "Kakamega", "Lurambi", "Simple and easy to repair, a proven work bike."],
  ["motorbike", "TVS", "Jupiter", 2022, "Scooter", 6000, "Petrol", "Automatic", "Kenyan used", 110, 138000, "Mombasa", "Likoni", "Smooth scooter with a large boot."],
  ["motorbike", "Honda", "CRF 250L", 2021, "Off-road", 7200, "Petrol", "Manual", "Foreign used", 250, 640000, "Nanyuki", "Town Centre", "Capable dual-sport bike for tarmac and trails."],
  ["motorbike", "Yamaha", "NMAX 155", 2021, "Scooter", 9000, "Petrol", "Automatic", "Foreign used", 155, 430000, "Nairobi", "Westlands", "Premium scooter with ABS and a roomy under-seat compartment."],
  ["electric_bike", "Spiro", "Ekon", 2023, "Boda boda", 6000, "Electric", "Automatic", "Kenyan used", 80, 215000, "Nairobi", "Embakasi", "Battery-swap electric boda boda designed for daily city work."],
  ["electric_bike", "Roam", "Air", 2023, "Commuter", 4500, "Electric", "Automatic", "Kenyan used", 100, 330000, "Nairobi", "Kilimani", "Electric motorbike with a removable battery and low cost per kilometre."],
  ["electric_bike", "Yadea", "G5", 2022, "Scooter", 5200, "Electric", "Automatic", "Kenyan used", 70, 145000, "Mombasa", "Nyali", "Quiet electric scooter with a bright display and a USB port."],
  ["electric_bike", "NIU", "NQi Sport", 2022, "Scooter", 3800, "Electric", "Automatic", "Foreign used", 75, 185000, "Nairobi", "Lavington", "Smart electric scooter with app connectivity."],
  ["electric_bike", "Yadea", "C1S", 2023, "Scooter", 120, "Electric", "Automatic", "New", 55, 125000, "Nakuru", "Milimani", "A new electric scooter with a charger and warranty card."],
  ["electric_bike", "Spiro", "Ekon Cargo", 2023, "Cargo", 7500, "Electric", "Automatic", "Kenyan used", 70, 235000, "Kisumu", "Milimani", "Reinforced frame and rack for deliveries."],
  ["electric_bike", "Roam", "Move", 2022, "Commuter", 9000, "Electric", "Automatic", "Kenyan used", 90, 260000, "Nairobi", "Roysambu", "Comfortable commuter with regenerative braking."],
  ["electric_bike", "Ecobike", "Trail 500", 2023, "Mountain", 90, "Electric", "Automatic", "New", 60, 95000, "Nanyuki", "Town Centre", "Pedal-assist electric mountain bike with front suspension."],
  ["electric_bike", "Xiaomi", "Electric Scooter 4", 2023, "Scooter", 80, "Electric", "Automatic", "New", 40, 55000, "Nairobi", "Kilimani", "Foldable stand-up scooter for short trips, fits in a car boot."],
  ["electric_bike", "Yadea", "Ladybird", 2022, "Commuter", 6700, "Electric", "Automatic", "Kenyan used", 65, 118000, "Eldoret", "Elgon View", "Light, step-through frame, easy to ride."],
  ["electric_bike", "NIU", "UQi GT", 2023, "Scooter", 1500, "Electric", "Automatic", "Foreign used", 60, 160000, "Mombasa", "Bamburi", "Compact electric scooter with LED lights."],
  ["electric_bike", "Ecobike", "City Cruiser", 2023, "Commuter", 60, "Electric", "Automatic", "New", 50, 78000, "Thika", "Makongeni", "Pedal-assist city bike with a rear rack and mudguards."],
];

export type SampleListing = Record<string, unknown>;

/** The rows ready for prisma.listing.create (without seller_id). The same input always gives the same rows. */
export function sampleListings(now = new Date()): SampleListing[] {
  const expires = new Date(now.getTime() + 5 * 365 * 86400_000);
  return ROWS.map(([cls, make, model, year, type, km, fuel, trans, cond, cc, price, county, area, note]) => {
    const kind = cls === "car" ? "car" : cls === "motorbike" ? "motorbike" : "electric bike";
    return {
      listing_type: "vehicle", vehicle_class: cls, is_sample: true, status: "live", expires_at: expires,
      title: composeTitle(year, make, model), make, model, year, body_type: type, mileage_km: km, fuel, transmission: trans,
      vehicle_condition: cond, engine_cc: cls === "electric_bike" ? null : cc, battery_range_km: cls === "electric_bike" ? cc : null,
      price, negotiable: price % 2 === 0, county, subcounty: area, registration_no: null,
      description: `Sample listing. ${note} This is an example of how a ${kind} appears on DingaSoko. It is not a real ${kind} for sale and has no seller to contact.`,
    };
  });
}

/** Stock photo for a sample listing: a fixed picture per listing id from loremflickr.com (a free random-photo service). Not matched to make or model. */
const PHOTO_SETS: Record<string, [string, number]> = { car: ["car", 101], motorbike: ["motorcycle,bicycle", 201], electric_bike: ["ebike,electric-bike", 301] };
export const samplePhotoUrl = (vehicleClass: string, id: number): string => {
  const [tag, base] = PHOTO_SETS[vehicleClass] || PHOTO_SETS.car;
  return `https://loremflickr.com/1000/667/${tag}?lock=${base + (id % 50)}`;
};
