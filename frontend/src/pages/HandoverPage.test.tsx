import { describe, it, expect, vi, beforeEach } from "vitest"

import { screen, waitFor, fireEvent } from "@testing-library/react"

import userEvent from "@testing-library/user-event"

import { render } from "../test/testUtils"

import HandoverPage, { describeMove } from "./HandoverPage"

import type { Handover, House } from "../types"

vi.mock("@mantine/notifications", () => ({
  notifications: { show: vi.fn() },

  Notifications: () => null,
}))

const mockList = vi.fn()

const mockCreate = vi.fn()

const mockGetHouses = vi.fn()

const mockMoveWithin = vi.fn()

vi.mock("../api/houses", () => ({
  handoversApi: {
    list: () => mockList(),

    create: (...args: unknown[]) => mockCreate(...args),

    invitationPreview: vi.fn(),

    resendInvitation: vi.fn(),

    cancel: vi.fn(),

    updateDates: vi.fn(),

    moveWithin: (...args: unknown[]) => mockMoveWithin(...args),
  },

  housesApi: {
    getHouses: () => mockGetHouses(),
  },
}))

const house40: House = {
  id: 26,

  slug: "40",

  name: "Kløverbakkevej 40",

  description: "",

  address: "",

  profile_picture: null,

  inhabitant_count: 2,

  inhabitants: [
    {
      id: 70,

      first_name: "Gammel",

      last_name: "Et",

      profile_picture: null,

      bio: "",
    },
    {
      id: 81,

      first_name: "Gammel",

      last_name: "To",

      profile_picture: null,

      bio: "",
    },
  ],

  children: [],

  cars: [],

  created_at: "2026-01-01T00:00:00Z",
}

const planned: Handover = {
  id: 1,

  house: 26,

  house_name: "Kløverbakkevej 40",

  house_slug: "40",

  handover_date: "2026-11-15",

  invite_on: "2026-11-13",

  access_until: "2026-12-15",

  reset_household: true,

  outgoing: [
    {
      id: 70,

      first_name: "Gammel",

      last_name: "Et",

      is_active: true,

      moved_out_on: null,

      upcoming_food_shifts: ["2026-11-20"],
    },
  ],

  invitations: [
    {
      id: 5,

      first_name: "Ny",

      last_name: "Beboer",

      email: "ny@example.com",

      phone_number: "12345678",

      send_on: "2026-11-13",

      sent_at: null,

      used_at: null,

      expires_at: "2026-11-27T00:00:00Z",

      status: "scheduled",
    },
  ],

  created_by_name: "Admin",

  created_at: "2026-10-30T10:00:00Z",

  household_reset_at: null,

  moved_out_at: null,

  access_ended_at: null,

  can_cancel: true,
}

describe("HandoverPage", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mockList.mockResolvedValue([planned])

    mockGetHouses.mockResolvedValue([house40])

    mockCreate.mockResolvedValue(planned)
  })

  it("lists a planned handover with who moves and the maddag to cover", async () => {
    render(<HandoverPage />)

    // The handover's badge, and the invitation's.
    expect(await screen.findAllByText("Planlagt")).toHaveLength(2)

    expect(screen.getByText("ny@example.com")).toBeInTheDocument()

    expect(screen.getByText("12345678")).toBeInTheDocument()

    expect(screen.getByText(/Står på madhold 20\/11/)).toBeInTheDocument()

    // The old household keeps its things until a newcomer takes over.
    expect(
      screen.getByText(/Når den første nye beboer logger ind, senest/),
    ).toBeInTheDocument()

    expect(screen.getByRole("button", { name: "Annullér" })).toBeInTheDocument()
  })

  it("moves the whole house out by default and sends the new residents", async () => {
    render(<HandoverPage />)

    fireEvent.click(await screen.findByRole("button", { name: /Ny$/ }))

    const user = userEvent.setup()

    await user.click(await screen.findByPlaceholderText("Vælg hus"))

    await user.click(
      await screen.findByRole("option", {
        name: "Kløverbakkevej 40",
        hidden: true,
      }),
    )

    expect(await screen.findByLabelText("Gammel Et")).toBeChecked()

    expect(screen.getByLabelText("Gammel To")).toBeChecked()

    expect(screen.getByLabelText(/Nulstil husets oplysninger/)).toBeChecked()

    fireEvent.change(screen.getByLabelText("Fornavn"), {
      target: { value: "Ny" },
    })

    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: " ny@example.com " },
    })

    fireEvent.click(screen.getByRole("button", { name: "Gem" }))

    await waitFor(() => expect(mockCreate).toHaveBeenCalled())

    const payload = mockCreate.mock.calls[0][0]

    expect(payload).toMatchObject({
      house: "40",

      reset_household: true,

      outgoing: [70, 81],

      incoming: [
        {
          first_name: "Ny",

          last_name: "",

          email: "ny@example.com",

          phone_number: "",
        },
      ],
    })
  })
  it("leaves out a deactivated account still in the house", async () => {
    mockGetHouses.mockResolvedValue([
      {
        ...house40,

        inhabitants: [
          ...(house40.inhabitants ?? []).map((u) => ({
            ...u,
            is_active: true,
          })),
          {
            id: 99,

            first_name: "Gammel",

            last_name: "Deaktiveret",

            profile_picture: null,

            bio: "",

            is_active: false,
          },
        ],
      },
    ])

    render(<HandoverPage />)

    fireEvent.click(await screen.findByRole("button", { name: /Ny$/ }))

    const user = userEvent.setup()

    await user.click(await screen.findByPlaceholderText("Vælg hus"))

    await user.click(
      await screen.findByRole("option", {
        name: "Kløverbakkevej 40",
        hidden: true,
      }),
    )

    expect(await screen.findByLabelText("Gammel Et")).toBeChecked()

    expect(
      screen.queryByLabelText("Gammel Deaktiveret"),
    ).not.toBeInTheDocument()

    // Everyone who can move does, so the house can still be reset.
    expect(screen.getByLabelText(/Nulstil husets oplysninger/)).toBeChecked()

    fireEvent.change(screen.getByLabelText("Fornavn"), {
      target: { value: "Ny" },
    })

    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "ny@example.com" },
    })

    fireEvent.click(screen.getByRole("button", { name: "Gem" }))

    await waitFor(() => expect(mockCreate).toHaveBeenCalled())

    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      outgoing: [70, 81],

      reset_household: true,
    })
  })

  it("moves a household within the community with its things", async () => {
    const house31: House = {
      ...house40,
      id: 13,
      slug: "31",
      name: "Kløverbakkevej 31",
      inhabitants: [],
      inhabitant_count: 0,
    }

    mockGetHouses.mockResolvedValue([house40, house31])

    mockMoveWithin.mockResolvedValue({
      residents: 2,
      children: 0,
      cars: 0,
      description: true,
      picture: false,
      preferences: 4,
      registrations: 0,
      locked_registrations_left: [],
    })

    render(<HandoverPage />)

    fireEvent.click(
      await screen.findByRole("button", { name: "Intern flytning" }),
    )

    const user = userEvent.setup()

    const [fromSelect, toSelect] =
      await screen.findAllByPlaceholderText("Vælg hus")

    await user.click(fromSelect)

    await user.click(
      (
        await screen.findAllByRole("option", {
          name: "Kløverbakkevej 40",
          hidden: true,
        })
      )[0],
    )

    await user.click(toSelect)

    await user.click(
      (
        await screen.findAllByRole("option", {
          name: "Kløverbakkevej 31",
          hidden: true,
        })
      ).at(-1)!,
    )

    expect(await screen.findByLabelText("Gammel Et")).toBeChecked()

    expect(screen.getByLabelText("Husstandens ting flytter med")).toBeChecked()

    // Someone staying behind keeps the household's things where they are.
    await user.click(screen.getByLabelText("Gammel To"))

    expect(
      screen.queryByLabelText("Husstandens ting flytter med"),
    ).not.toBeInTheDocument()

    await user.click(screen.getByLabelText("Gammel To"))

    fireEvent.click(screen.getByRole("button", { name: "Flyt" }))

    await waitFor(() => expect(mockMoveWithin).toHaveBeenCalled())

    expect(mockMoveWithin.mock.calls[0][0]).toEqual({
      from_house: "40",
      to_house: "31",
      residents: [70, 81],
      bring_household: true,
    })
  })
})

describe("describeMove", () => {
  it("names what moved and what stayed", () => {
    expect(
      describeMove({
        residents: 2,
        children: 1,
        cars: 0,
        description: true,
        picture: true,
        preferences: 4,
        registrations: 1,
        locked_registrations_left: ["2026-12-23", "2026-12-24"],
      }),
    ).toBe(
      "Flyttet: 2 beboere, 1 barn, beskrivelse, billede, madpræferencer, 1 madtilmelding. 2 låste madtilmeldinger blev på det gamle hus.",
    )
  })
})
