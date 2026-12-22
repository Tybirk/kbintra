/**
 * Houses API functions
 */

import { apiClient } from "./client"
import { asArray } from "./helpers"

import type {
  Car,
  Child,
  Handover,
  HandoverCreateInput,
  HandoverDatesInput,
  House,
  InternalMoveInput,
  InternalMoveSummary,
  InvitationEmailPreview,
} from "../types"

export interface UpdateHouseData {
  description?: string
}

export interface CreateChildData {
  name: string

  birthdate?: string | null
}

export interface UpdateChildData {
  name?: string

  birthdate?: string | null
}

export interface CreateCarData {
  license_plate: string

  is_electric?: boolean
}

/** Bildeling attributes, editable from "Mine biler". */
export interface CarSharingFields {
  is_shared?: boolean

  rate_per_km?: string | null

  make?: string

  model_name?: string

  color?: string

  year?: number | null

  seats?: number | null

  has_tow_hitch?: boolean

  has_isofix?: boolean

  dogs_allowed?: boolean

  has_charge_fob?: boolean

  equipment_note?: string

  practical_note?: string

  /** Ticking this records acceptance of the terms currently in force. */
  accept_terms?: boolean
}

export interface UpdateCarData extends CarSharingFields {
  license_plate?: string

  is_electric?: boolean
}

export const housesApi = {
  async getHouses(): Promise<House[]> {
    const response = await apiClient.get("/houses/")

    return asArray(response.data)
  },

  async getHouse(slug: string): Promise<House> {
    const response = await apiClient.get<House>(`/houses/${slug}/`)

    return response.data
  },

  async getMyHouse(): Promise<House> {
    const response = await apiClient.get<House>("/houses/my/")

    return response.data
  },

  async updateMyHouse(data: UpdateHouseData): Promise<House> {
    const response = await apiClient.patch<House>("/houses/my/", data)

    return response.data
  },

  async updateMyHousePicture(file: File): Promise<House> {
    const formData = new FormData()

    formData.append("profile_picture", file)

    const response = await apiClient.patch<House>("/houses/my/", formData)

    return response.data
  },

  async getChildren(): Promise<Child[]> {
    const response = await apiClient.get("/houses/my/children/")

    return asArray(response.data)
  },

  async createChild(data: CreateChildData): Promise<Child> {
    const response = await apiClient.post<Child>("/houses/my/children/", data)

    return response.data
  },

  async updateChild(id: number, data: UpdateChildData): Promise<Child> {
    const response = await apiClient.patch<Child>(
      `/houses/my/children/${id}/`,

      data,
    )

    return response.data
  },

  async updateChildPicture(id: number, file: File): Promise<Child> {
    const formData = new FormData()

    formData.append("profile_picture", file)

    const response = await apiClient.patch<Child>(
      `/houses/my/children/${id}/`,
      formData,
    )

    return response.data
  },

  async deleteChild(id: number): Promise<void> {
    await apiClient.delete(`/houses/my/children/${id}/`)
  },

  async getCars(): Promise<Car[]> {
    const response = await apiClient.get("/houses/my/cars/")

    return asArray(response.data)
  },

  async createCar(data: CreateCarData): Promise<Car> {
    const response = await apiClient.post<Car>("/houses/my/cars/", data)

    return response.data
  },

  async updateCar(id: number, data: UpdateCarData): Promise<Car> {
    const response = await apiClient.patch<Car>(`/houses/my/cars/${id}/`, data)

    return response.data
  },

  async deleteCar(id: number): Promise<void> {
    await apiClient.delete(`/houses/my/cars/${id}/`)
  },
}

/** Staff only: handovers — residents moving out, new ones moving in. */
export const handoversApi = {
  async list(): Promise<Handover[]> {
    const response = await apiClient.get("/houses/handovers/")

    return asArray(response.data)
  },

  async create(data: HandoverCreateInput): Promise<Handover> {
    const response = await apiClient.post<Handover>("/houses/handovers/", data)

    return response.data
  },

  async updateDates(id: number, data: HandoverDatesInput): Promise<Handover> {
    const response = await apiClient.patch<Handover>(
      `/houses/handovers/${id}/`,
      data,
    )

    return response.data
  },

  async cancel(id: number): Promise<void> {
    await apiClient.delete(`/houses/handovers/${id}/`)
  },

  async resendInvitation(invitationId: number): Promise<Handover> {
    const response = await apiClient.post<Handover>(
      `/houses/handovers/invitations/${invitationId}/resend/`,
    )

    return response.data
  },

  async invitationPreview(firstName: string): Promise<InvitationEmailPreview> {
    const response = await apiClient.get<InvitationEmailPreview>(
      "/houses/handovers/invitation-preview/",
      { params: { first_name: firstName } },
    )

    return response.data
  },

  async moveWithin(data: InternalMoveInput): Promise<InternalMoveSummary> {
    const response = await apiClient.post<InternalMoveSummary>(
      "/houses/internal-move/",
      data,
    )

    return response.data
  },
}
