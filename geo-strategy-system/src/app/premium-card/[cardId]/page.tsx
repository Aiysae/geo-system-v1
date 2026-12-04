import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { openCard } from "@/lib/premium-card/store"
import { VisitorCard } from "./visitor"
export const dynamic="force-dynamic"
export const metadata:Metadata={title:"员工智能名片",robots:{index:false,follow:false}}
export default async function Page({params}:{params:Promise<{cardId:string}>}) {
  const card=await openCard((await params).cardId)
  if (!card) notFound()
  return <VisitorCard card={card.view}/>
}
