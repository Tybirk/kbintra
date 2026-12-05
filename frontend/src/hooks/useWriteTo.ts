import { useState } from "react"

import { useNavigate } from "react-router-dom"

import { useQueryClient } from "@tanstack/react-query"

import { messagingApi } from "../api/messaging"

import { useAuthStore } from "../store/authStore"

/** What "Ny besked" is opened with when another page picks the recipients. */
export interface NewMessageState {
  recipientIds: number[]
}

/**
 * Write to a group of people, such as a madhold: open the chat you already
 * have with exactly them, or else "Ny besked" with them as recipients. Nothing
 * is created until the first message is sent, so a tap by mistake leaves no
 * empty group chat behind, and a second tap does not start a second chat.
 */
export function useWriteTo() {
  const navigate = useNavigate()

  const queryClient = useQueryClient()

  const { user } = useAuthStore()

  const [isOpening, setIsOpening] = useState(false)

  const writeTo = async (userIds: number[]) => {
    const recipientIds = [...new Set(userIds)].filter((id) => id !== user?.id)

    if (recipientIds.length === 0) return

    setIsOpening(true)

    try {
      const conversations = await queryClient
        .fetchQuery({
          queryKey: ["conversations"],

          queryFn: messagingApi.getConversations,
        })
        .catch(() => [])

      const wanted = [...recipientIds].sort((a, b) => a - b).join(",")

      const existing = conversations.find(
        (c) =>
          (c.other_participants ?? [])
            .map((p) => p.id)
            .sort((a, b) => a - b)
            .join(",") === wanted,
      )

      if (existing) {
        navigate(`/beskeder/${existing.id}`)
      } else {
        const state: NewMessageState = { recipientIds }

        navigate("/beskeder/ny", { state })
      }
    } finally {
      setIsOpening(false)
    }
  }

  return { writeTo, isOpening }
}
