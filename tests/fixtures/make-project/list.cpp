#include "list.h"

void append(Node*& head, int value) {
  Node* node = new Node{value, nullptr};
  if (head == nullptr) {
    head = node;
    return;
  }

  Node* current = head;
  while (current->next != nullptr) {
    current = current->next;
  }
  current->next = node;
}

int count(const Node* head) {
  int total = 0;
  while (head != nullptr) {
    ++total;
    head = head->next;
  }
  return total;
}
