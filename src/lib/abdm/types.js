/**
 * ABDM Mock Adapter Types & Institution Definitions
 *
 * Simulated Ayushman Bharat Digital Mission (ABDM) interfaces
 * for National Health Stack interoperability.
 */
export const PARTICIPATING_INSTITUTIONS = [
    {
        id: "HIP-MAX-001",
        name: "Max Super Speciality Hospital, Saket",
        type: "hospital",
        city: "New Delhi",
        state: "Delhi",
        endpointUrl: "https://mock.abdm.gateway/hip/max-saket/v1",
        isMockHip: true,
    },
    {
        id: "HIP-APOLLO-002",
        name: "Apollo Clinics, Indiranagar",
        type: "clinic",
        city: "Bengaluru",
        state: "Karnataka",
        endpointUrl: "https://mock.abdm.gateway/hip/apollo-indiranagar/v1",
        isMockHip: true,
    },
    {
        id: "HIP-LAL-003",
        name: "Dr. Lal PathLabs Central Reference Lab",
        type: "laboratory",
        city: "Rohini, New Delhi",
        state: "Delhi",
        endpointUrl: "https://mock.abdm.gateway/hip/dr-lal-pathlabs/v1",
        isMockHip: true,
    },
    {
        id: "HIP-FORTIS-004",
        name: "Fortis Hospital, Bannerghatta Road",
        type: "speciality",
        city: "Bengaluru",
        state: "Karnataka",
        endpointUrl: "https://mock.abdm.gateway/hip/fortis-bannerghatta/v1",
        isMockHip: true,
    },
];
